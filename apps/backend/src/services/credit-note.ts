import { Booking } from "../models/Booking.js";
import { Invoice, IInvoice } from "../models/Invoice.js";
import { CreditNote, CreditNoteSequence, ICreditNote } from "../models/CreditNote.js";
import { calculateFinancialYear, formatAmountInWords, generateInvoiceForBooking } from "./invoice.js";

export interface GenerateCreditNoteParams {
  bookingId: string;
  refundPaise: number;
  reason?: "ORDER_CANCELLED" | "PARTIAL_REFUND" | "SERVICE_DEFICIENCY" | "PRICE_ADJUSTMENT";
  refundId?: string | undefined;
  gatewayRefundId?: string | undefined;
  notes?: string | undefined;
}

/**
 * Atomically generates next sequential Credit Note number for the financial year.
 * Complies with Section 34 CGST Act: ZA-CN-FY2627-XXXXXX.
 */
export async function getNextCreditNoteNumber(fyCode: string): Promise<{ creditNoteNumber: string; sequenceNumber: number }> {
  const seqDoc = await CreditNoteSequence.findByIdAndUpdate(
    fyCode,
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: "after" },
  );

  let sequenceNumber = seqDoc?.seq || 1;
  let creditNoteNumber = `ZA-CN-${fyCode}-${String(sequenceNumber).padStart(6, "0")}`;

  // Self-heal counter desynchronization if pre-existing records exist
  const conflict = await CreditNote.findOne({ creditNoteNumber }).lean();
  if (conflict) {
    const highest = await CreditNote.findOne({ fyCode }).sort({ sequenceNumber: -1 }).lean();
    sequenceNumber = (highest?.sequenceNumber || sequenceNumber) + 1;
    await CreditNoteSequence.findByIdAndUpdate(fyCode, { $set: { seq: sequenceNumber } }, { upsert: true });
    creditNoteNumber = `ZA-CN-${fyCode}-${String(sequenceNumber).padStart(6, "0")}`;
  }

  return { creditNoteNumber, sequenceNumber };
}

/**
 * Generates an immutable, GST-compliant Credit Note for a refund or cancellation.
 * Complies with Section 34 of the Central Goods and Services Tax Act, 2017.
 */
export async function generateCreditNoteForRefund(params: GenerateCreditNoteParams): Promise<ICreditNote> {
  const { bookingId, refundPaise, reason = "ORDER_CANCELLED", refundId, gatewayRefundId, notes } = params;

  if (refundPaise <= 0) {
    throw new Error(`Refund amount must be greater than zero. Received: ${refundPaise}`);
  }

  // 1. Check if credit note already exists for this refundId / bookingId
  if (refundId) {
    const existing = await CreditNote.findOne({ "refundDetails.refundId": refundId });
    if (existing) return existing;
  }

  // 2. Load authoritative booking record
  const booking: any = await Booking.findOne({ bookingId }).lean();
  if (!booking) {
    throw new Error(`Booking ${bookingId} not found.`);
  }

  // 3. Ensure anchor Invoice exists
  const invoice: IInvoice =
    (await Invoice.findOne({ bookingId })) || (await generateInvoiceForBooking(bookingId));

  const { financialYear, fyCode } = calculateFinancialYear(new Date());

  // 4. Calculate proportional GST credit breakdown
  // Net taxable credit = refund / 1.18
  const taxableCreditPaise = Math.round(refundPaise / 1.18);
  const totalTaxCreditPaise = refundPaise - taxableCreditPaise;

  const isInterState = invoice.taxBreakdown.isInterState;
  let cgstCreditPaise = 0;
  let sgstCreditPaise = 0;
  let igstCreditPaise = 0;

  if (isInterState) {
    igstCreditPaise = totalTaxCreditPaise;
  } else {
    cgstCreditPaise = Math.round(totalTaxCreditPaise / 2);
    sgstCreditPaise = totalTaxCreditPaise - cgstCreditPaise;
  }

  // 5. Generate sequential Credit Note number
  const { creditNoteNumber, sequenceNumber } = await getNextCreditNoteNumber(fyCode);

  const creditNoteData = {
    creditNoteNumber,
    originalInvoiceNumber: invoice.invoiceNumber,
    bookingId: booking.bookingId,
    customerUid: booking.customerUid,
    financialYear,
    fyCode,
    sequenceNumber,
    issuedAt: new Date(),
    status: "ISSUED" as const,
    reason,
    provider: invoice.provider,
    customer: invoice.customer,
    originalPricing: {
      totalPaise: invoice.pricing.totalPaise,
      taxableSubtotalPaise: invoice.pricing.taxableSubtotalPaise,
      totalTaxPaise: invoice.pricing.totalTaxPaise,
    },
    creditPricing: {
      refundPaise,
      taxableCreditPaise,
      cgstCreditPaise,
      sgstCreditPaise,
      igstCreditPaise,
      totalTaxCreditPaise,
      currency: "INR",
    },
    taxBreakdown: {
      isInterState,
      cgstRate: isInterState ? 0 : 0.09,
      sgstRate: isInterState ? 0 : 0.09,
      igstRate: isInterState ? 0.18 : 0,
    },
    refundDetails: {
      refundId: refundId || null,
      gatewayRefundId: gatewayRefundId || null,
      reason: notes || reason,
      processedAt: new Date(),
    },
  };

  try {
    const created = await CreditNote.create(creditNoteData);
    return created;
  } catch (err: any) {
    if (err?.code === 11000 && refundId) {
      const raceWinner = await CreditNote.findOne({ "refundDetails.refundId": refundId });
      if (raceWinner) return raceWinner;
    }
    throw err;
  }
}

/**
 * Formats integer paise to INR string (e.g. 51800 -> "₹518.00").
 */
function fmtINR(paise: number): string {
  return "₹" + (Number(paise || 0) / 100).toFixed(2);
}

function escapeHtml(str: any): string {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Renders an official, print-ready, GST-compliant Credit Note in HTML.
 * Complies with Section 34 of the Central Goods and Services Tax Act, 2017.
 */
export function renderCreditNoteHtml(creditNote: ICreditNote): string {
  const p = creditNote.provider;
  const c = creditNote.customer;
  const cp = creditNote.creditPricing;
  const tb = creditNote.taxBreakdown;
  const rd = creditNote.refundDetails;
  const issuedDate = new Date(creditNote.issuedAt).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

  const amountInWords = formatAmountInWords(cp.refundPaise);

  const taxRowsHtml = tb.isInterState
    ? `
      <tr>
        <td colspan="4" style="text-align: right; padding: 6px 8px; color: #4b5563;">Integrated GST Credited (IGST @ 18%):</td>
        <td colspan="2" style="text-align: right; padding: 6px 8px; font-weight: 600;">${fmtINR(cp.igstCreditPaise)}</td>
      </tr>`
    : `
      <tr>
        <td colspan="4" style="text-align: right; padding: 6px 8px; color: #4b5563;">Central GST Credited (CGST @ 9%):</td>
        <td colspan="2" style="text-align: right; padding: 6px 8px; font-weight: 600;">${fmtINR(cp.cgstCreditPaise)}</td>
      </tr>
      <tr>
        <td colspan="4" style="text-align: right; padding: 6px 8px; color: #4b5563;">State GST Credited (SGST @ 9%):</td>
        <td colspan="2" style="text-align: right; padding: 6px 8px; font-weight: 600;">${fmtINR(cp.sgstCreditPaise)}</td>
      </tr>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>GST Credit Note · ${escapeHtml(creditNote.creditNoteNumber)}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      margin: 0;
      padding: 30px 20px;
      color: #111827;
      background: #f9fafb;
    }
    .invoice-card {
      max-width: 820px;
      margin: 0 auto;
      background: #ffffff;
      padding: 36px 40px;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);
    }
    .invoice-head {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid #b91c1c;
      padding-bottom: 20px;
      margin-bottom: 24px;
    }
    .brand-title {
      font-size: 26px;
      font-weight: 800;
      color: #0f172a;
      margin: 0;
      letter-spacing: -0.5px;
    }
    .brand-sub {
      font-size: 13px;
      color: #b91c1c;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-top: 4px;
    }
    .invoice-meta {
      text-align: right;
    }
    .invoice-tag {
      display: inline-block;
      font-size: 12px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      padding: 3px 10px;
      border-radius: 9999px;
      margin-bottom: 8px;
      color: #b91c1c;
      background: #fee2e2;
    }
    .invoice-num {
      font-size: 18px;
      font-weight: 700;
      color: #0f172a;
      font-family: monospace;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 24px;
      margin-bottom: 24px;
    }
    .box {
      background: #f8fafc;
      padding: 16px;
      border-radius: 8px;
      border: 1px solid #e2e8f0;
      font-size: 13px;
      line-height: 1.5;
    }
    .box h3 {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: #64748b;
      margin: 0 0 8px 0;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 20px 0;
      font-size: 13px;
    }
    th {
      background: #1e293b;
      color: #ffffff;
      padding: 10px 8px;
      font-weight: 600;
      font-size: 12px;
      text-transform: uppercase;
    }
    .amount-words {
      background: #fef2f2;
      border: 1px dashed #fca5a5;
      padding: 12px 16px;
      border-radius: 8px;
      font-size: 13px;
      color: #991b1b;
      margin: 16px 0;
    }
    .footer-notice {
      border-top: 1px solid #e2e8f0;
      padding-top: 16px;
      margin-top: 24px;
      font-size: 11px;
      color: #64748b;
      text-align: center;
      line-height: 1.4;
    }
    .no-print {
      text-align: center;
      margin-bottom: 20px;
    }
    .print-btn {
      background: #0f172a;
      color: white;
      border: none;
      padding: 10px 20px;
      border-radius: 6px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    @media print {
      body { background: white; padding: 0; }
      .invoice-card { border: none; box-shadow: none; padding: 0; }
      .no-print { display: none; }
    }
  </style>
</head>
<body>
  <div class="no-print">
    <button class="print-btn" onclick="window.print()">🖨 Print or Save as PDF</button>
  </div>

  <div class="invoice-card">
    <div class="invoice-head">
      <div>
        <h1 class="brand-title">ZoAssist</h1>
        <div class="brand-sub">${escapeHtml(p.legalName)} · GST Credit Note</div>
      </div>
      <div class="invoice-meta">
        <span class="invoice-tag">${escapeHtml(creditNote.status)}</span>
        <div class="invoice-num">${escapeHtml(creditNote.creditNoteNumber)}</div>
        <div style="font-size: 13px; color: #64748b; margin-top: 4px;">Date: <strong>${issuedDate}</strong></div>
        <div style="font-size: 12px; color: #64748b;">Financial Year: <strong>${escapeHtml(creditNote.financialYear)}</strong></div>
      </div>
    </div>

    <div class="grid-2">
      <div class="box">
        <h3>Supplier (Provider Details)</h3>
        <strong>${escapeHtml(p.legalName)}</strong><br>
        Trade Name: ${escapeHtml(p.tradeName)}<br>
        GSTIN: <strong>${escapeHtml(p.gstin)}</strong><br>
        SAC Code: <strong>${escapeHtml(p.sacCode)}</strong><br>
        State: ${escapeHtml(p.state)} (State Code: ${escapeHtml(p.stateCode)})<br>
        ${escapeHtml(p.address)}<br>
        Email: ${escapeHtml(p.supportEmail)} · Support: ${escapeHtml(p.supportPhone)}
      </div>

      <div class="box">
        <h3>Recipient (Customer Details)</h3>
        <strong>${escapeHtml(c.name)}</strong><br>
        ${c.phone ? `Phone: ${escapeHtml(c.phone)}<br>` : ""}
        ${escapeHtml(c.address)}<br>
        City: ${escapeHtml(c.city)}${c.pinCode ? ` - ${escapeHtml(c.pinCode)}` : ""}<br>
        State: ${escapeHtml(c.state || "Uttar Pradesh")} (State Code: ${escapeHtml(c.stateCode || "09")})<br>
        Original Invoice: <strong>${escapeHtml(creditNote.originalInvoiceNumber)}</strong><br>
        Booking ID: <strong>${escapeHtml(creditNote.bookingId)}</strong>
      </div>
    </div>

    <div class="box" style="margin-bottom: 20px; background: #fff1f2; border-color: #fecdd3;">
      <h3 style="color: #9f1239;">Credit Reason & Statutory Reference</h3>
      Reason for Credit Note: <strong>${escapeHtml(creditNote.reason.replace(/_/g, " "))}</strong><br>
      Original Tax Invoice Number: <strong style="font-family: monospace;">${escapeHtml(creditNote.originalInvoiceNumber)}</strong><br>
      ${rd.refundId ? `Platform Refund ID: <span style="font-family: monospace;">${escapeHtml(rd.refundId)}</span><br>` : ""}
      ${rd.gatewayRefundId ? `Gateway Payment Refund Reference: <span style="font-family: monospace;">${escapeHtml(rd.gatewayRefundId)}</span>` : ""}
    </div>

    <table>
      <thead>
        <tr>
          <th style="width: 5%;">#</th>
          <th style="width: 45%; text-align: left;">Credit Description</th>
          <th style="width: 12%;">SAC Code</th>
          <th style="width: 18%; text-align: right;">Taxable Value (₹)</th>
          <th style="width: 20%; text-align: right;">Total Credit (₹)</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td style="text-align: center; border-bottom: 1px solid #e5e7eb; padding: 10px 8px;">1</td>
          <td style="border-bottom: 1px solid #e5e7eb; padding: 10px 8px;">
            <strong>Adjustment for ${escapeHtml(creditNote.reason.replace(/_/g, " "))}</strong><br>
            <span style="font-size: 12px; color: #6b7280;">Reversal against Invoice ${escapeHtml(creditNote.originalInvoiceNumber)}</span>
          </td>
          <td style="text-align: center; border-bottom: 1px solid #e5e7eb; padding: 10px 8px; font-family: monospace;">998533</td>
          <td style="text-align: right; border-bottom: 1px solid #e5e7eb; padding: 10px 8px;">${fmtINR(cp.taxableCreditPaise)}</td>
          <td style="text-align: right; border-bottom: 1px solid #e5e7eb; padding: 10px 8px; font-weight: 600;">${fmtINR(cp.refundPaise)}</td>
        </tr>
      </tbody>
      <tfoot>
        <tr>
          <td colspan="4" style="text-align: right; padding: 10px 8px; border-top: 1px solid #0f172a; font-weight: 600;">Taxable Credit Subtotal:</td>
          <td style="text-align: right; padding: 10px 8px; border-top: 1px solid #0f172a; font-weight: 600;">${fmtINR(cp.taxableCreditPaise)}</td>
        </tr>
        ${taxRowsHtml}
        <tr style="background: #f8fafc; font-size: 15px;">
          <td colspan="4" style="text-align: right; padding: 12px 8px; border-top: 2px solid #b91c1c; font-weight: 800;">Total Tax Credit & Refund (Inclusive of GST):</td>
          <td style="text-align: right; padding: 12px 8px; border-top: 2px solid #b91c1c; font-weight: 800; color: #b91c1c;">${fmtINR(cp.refundPaise)}</td>
        </tr>
      </tfoot>
    </table>

    <div class="amount-words">
      Credit Amount in Words: <strong>${escapeHtml(amountInWords)}</strong>
    </div>

    <div class="grid-2" style="margin-top: 16px;">
      <div style="font-size: 12px; color: #4b5563; line-height: 1.5;">
        <strong>Adjustment Information:</strong><br>
        Credit Note Status: <strong>${escapeHtml(creditNote.status)}</strong><br>
        Adjustment Date: ${issuedDate}<br>
        Original Invoice Value: ${fmtINR(creditNote.originalPricing.totalPaise)}<br>
        Refund Amount Credited: ${fmtINR(cp.refundPaise)}
      </div>
      <div style="text-align: right; font-size: 12px; color: #4b5563;">
        <div style="display: inline-block; text-align: center; border: 1px dashed #cbd5e1; padding: 12px 24px; border-radius: 6px;">
          <span style="color: #0f172a; font-weight: 700;">ZoAssist Technologies Pvt Ltd</span><br>
          <span style="font-size: 11px; color: #b91c1c;">✔ Authorised Electronic Credit Seal</span>
        </div>
      </div>
    </div>

    <div class="footer-notice">
      This is a digitally generated GST Credit Note issued in compliance with Section 34 of the Central Goods and Services Tax Act, 2017.<br>
      No physical signature is required. For questions or billing queries, write to care@zoassist.in or call +91 1800 200 4567.
    </div>
  </div>
</body>
</html>`;
}
