import { Booking } from "../models/Booking.js";
import { Invoice, InvoiceSequence, IInvoice } from "../models/Invoice.js";
import { InvoiceVoidLedger } from "../models/InvoiceVoidLedger.js";

export interface FinancialYearInfo {
  financialYear: string;
  fyCode: string;
}

/**
 * Calculates Indian Financial Year (April 1 – March 31).
 * E.g., for Nov 2026: "2026-2027", "FY2627".
 * For Feb 2027: "2026-2027", "FY2627".
 */
export function calculateFinancialYear(date: Date = new Date()): FinancialYearInfo {
  const month = date.getMonth(); // 0 = Jan, 2 = Mar, 3 = Apr
  const fullYear = date.getFullYear();
  let startYear: number;
  let endYear: number;

  if (month < 3) {
    // Jan - Mar: belongs to previous calendar year's financial year
    startYear = fullYear - 1;
    endYear = fullYear;
  } else {
    // Apr - Dec: starts in current calendar year
    startYear = fullYear;
    endYear = fullYear + 1;
  }

  const startYY = String(startYear).slice(-2);
  const endYY = String(endYear).slice(-2);

  return {
    financialYear: `${startYear}-${endYear}`,
    fyCode: `FY${startYY}${endYY}`,
  };
}

/**
 * Atomically generates next sequential invoice number for the financial year.
 * Complies with Master Specification Part 18.3 #4: ZA-FY2627-XXXXXX.
 */
export async function getNextInvoiceNumber(fyCode: string): Promise<{ invoiceNumber: string; sequenceNumber: number }> {
  const seqDoc = await InvoiceSequence.findByIdAndUpdate(
    fyCode,
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: "after" },
  );

  let sequenceNumber = seqDoc?.seq || 1;
  let invoiceNumber = `ZA-${fyCode}-${String(sequenceNumber).padStart(6, "0")}`;

  // Self-heal counter desynchronization if pre-existing records exist
  const conflict = await Invoice.findOne({ invoiceNumber }).lean();
  if (conflict) {
    const highest = await Invoice.findOne({ fyCode }).sort({ sequenceNumber: -1 }).lean();
    sequenceNumber = (highest?.sequenceNumber || sequenceNumber) + 1;
    await InvoiceSequence.findByIdAndUpdate(fyCode, { $set: { seq: sequenceNumber } }, { upsert: true });
    invoiceNumber = `ZA-${fyCode}-${String(sequenceNumber).padStart(6, "0")}`;
  }

  return { invoiceNumber, sequenceNumber };
}

/**
 * Determines whether a transaction is Inter-State supply based on customer address/area.
 * ZoAssist billing entity is located in Uttar Pradesh (State code 09).
 */
export function isInterStateSupply(booking: any): boolean {
  const city = String(booking?.address?.city || "").toLowerCase();
  const areaId = String(booking?.serviceAreaId || "").toLowerCase();
  // Bengaluru or Karnataka is Inter-State (IGST 18%)
  if (city.includes("bengaluru") || city.includes("bangalore") || areaId.includes("bengaluru") || areaId.includes("koramangala")) {
    return true;
  }
  return false;
}

/**
 * Generates an immutable GST-compliant tax invoice for a booking.
 * Idempotent: If an invoice already exists for this booking, returns the existing record.
 */
export async function generateInvoiceForBooking(bookingId: string): Promise<IInvoice> {
  // 1. Idempotency check: Return existing invoice if already issued
  const existing = await Invoice.findOne({ bookingId });
  if (existing) {
    return existing;
  }

  // 2. Load authoritative booking record
  const booking: any = await Booking.findOne({ bookingId }).lean();
  if (!booking) {
    throw new Error(`Booking ${bookingId} not found.`);
  }

  const completedOrCreatedAt = booking.completedAt || booking.createdAt || new Date();
  const { financialYear, fyCode } = calculateFinancialYear(new Date(completedOrCreatedAt));

  // 3. Calculate GST and line item breakdown
  const totalPaise = Number(booking.totalPaise) || 0;
  const subtotalPaise = Number(booking.subtotalPaise) || 0;
  const discountPaise = Number(booking.discountPaise) || 0;
  const serviceFeePaise = Number(booking.serviceFeePaise) || 0;
  const amountPaidPaise = Number(booking.amountPaidPaise) || (booking.paymentStatus === "PAID" ? totalPaise : 0);

  // Standard 18% GST (net = total / 1.18, gst = total - net)
  const taxableSubtotalPaise = Math.round(totalPaise / 1.18);
  const totalTaxPaise = totalPaise - taxableSubtotalPaise;

  const isInterState = isInterStateSupply(booking);
  let cgstPaise = 0;
  let sgstPaise = 0;
  let igstPaise = 0;

  if (isInterState) {
    igstPaise = totalTaxPaise;
  } else {
    cgstPaise = Math.round(totalTaxPaise / 2);
    sgstPaise = totalTaxPaise - cgstPaise;
  }

  // 4. Generate sequential invoice number
  const { invoiceNumber, sequenceNumber } = await getNextInvoiceNumber(fyCode);

  const address = booking.address || {};
  const addressParts = [
    address.flatOrHouse,
    address.societyOrBuilding,
    address.locality,
    address.city,
    address.pinCode,
  ].filter(Boolean);

  const formattedAddress = addressParts.join(", ") || "Service Location";

  // Build items with SAC code and taxable values
  const items = Array.isArray(booking.items) && booking.items.length > 0
    ? booking.items.map((item: any) => {
        const itemTotal = Number(item.totalPaise) || 0;
        const itemTaxable = Math.round(itemTotal / 1.18);
        return {
          serviceId: item.serviceId || null,
          serviceName: item.serviceName || "Household Service",
          taskOptionName: item.taskOptionName || "Standard Option",
          hsnSacCode: "998533", // Cleaning, cooking, domestic services SAC code
          qty: Number(item.qty) || 1,
          unitPaise: Number(item.unitPaise) || itemTotal,
          totalPaise: itemTotal,
          taxablePaise: itemTaxable,
        };
      })
    : [
        {
          serviceName: "Domestic Help Service",
          taskOptionName: "Scheduled Visit",
          hsnSacCode: "998533",
          qty: 1,
          unitPaise: totalPaise,
          totalPaise: totalPaise,
          taxablePaise: taxableSubtotalPaise,
        },
      ];

  const providerState = isInterState ? "Uttar Pradesh" : "Uttar Pradesh";
  const providerStateCode = "09";

  const customerState = isInterState ? "Karnataka" : "Uttar Pradesh";
  const customerStateCode = isInterState ? "29" : "09";

  const invoiceData = {
    invoiceNumber,
    bookingId: booking.bookingId,
    customerUid: booking.customerUid,
    partnerUid: booking.assignedPartner?.partnerUid || null,
    partnerName: booking.assignedPartner?.name || null,
    financialYear,
    fyCode,
    sequenceNumber,
    issuedAt: new Date(),
    status: (booking.status === "REFUNDED"
      ? "REFUNDED"
      : (amountPaidPaise >= totalPaise && totalPaise > 0) ||
        booking.paymentStatus === "PAID" ||
        booking.paymentStatus === "PASS_COVERED"
      ? "PAID"
      : "ISSUED") as "ISSUED" | "PAID" | "REFUNDED" | "VOID",
    provider: {
      legalName: "ZoAssist Technologies Private Limited",
      tradeName: "ZoAssist",
      gstin: "07AABCZ1234F1Z5",
      sacCode: "998533",
      state: providerState,
      stateCode: providerStateCode,
      address: "Alpha 1 Commercial Complex, Greater Noida, Uttar Pradesh - 201310",
      supportEmail: "care@zoassist.in",
      supportPhone: "+91 1800 200 4567",
    },
    customer: {
      uid: booking.customerUid,
      name: address.contactName || address.label || "Customer",
      phone: address.contactPhone || undefined,
      address: formattedAddress,
      city: address.city || "Greater Noida",
      state: customerState,
      stateCode: customerStateCode,
      pinCode: address.pinCode || "",
    },
    items,
    pricing: {
      subtotalPaise,
      discountPaise,
      serviceFeePaise,
      taxableSubtotalPaise,
      cgstPaise,
      sgstPaise,
      igstPaise,
      totalTaxPaise,
      totalPaise,
      amountPaidPaise,
      currency: "INR",
    },
    taxBreakdown: {
      taxableSubtotalPaise,
      cgstRate: isInterState ? 0 : 0.09,
      cgstPaise,
      sgstRate: isInterState ? 0 : 0.09,
      sgstPaise,
      igstRate: isInterState ? 0.18 : 0,
      igstPaise,
      totalTaxPaise,
      isInterState,
    },
    paymentDetails: {
      paymentId: booking.paymentId || null,
      method: booking.paymentStatus === "PASS_COVERED" ? "VISIT_PASS" : "ONLINE",
      status: booking.paymentStatus || "PENDING",
      paidAt: booking.paymentStatus === "PAID" ? (booking.updatedAt || new Date()) : null,
    },
    serviceDetails: {
      scheduledDate: booking.scheduledDate || "",
      scheduledWindow: `${booking.scheduledWindowStart || "09:00"} - ${booking.scheduledWindowEnd || "10:00"}`,
      completedAt: booking.completedAt || null,
      serviceAreaId: booking.serviceAreaId || null,
    },
  };

  try {
    const created = await Invoice.create(invoiceData);
    await Booking.updateOne({ bookingId: booking.bookingId }, { $set: { invoiceNumber } }).catch(() => {});
    return created;
  } catch (err: any) {
    // If a concurrent call inserted it, return existing and log voided sequence for GSTR-1 compliance
    if (err?.code === 11000) {
      await InvoiceVoidLedger.create({
        fyCode,
        sequenceNumber,
        invoiceNumber,
        bookingId: booking.bookingId,
        reason: "CONCURRENT_ALLOCATION_ABORT",
        metadata: { originalError: err.message },
      }).catch(() => {});

      const raceWinner = await Invoice.findOne({ bookingId });
      if (raceWinner) return raceWinner;
    }
    throw err;
  }
}

/**
 * Converts paise into Indian Rupee words (e.g. 51800 -> "Five Hundred Eighteen Rupees Only").
 */
export function formatAmountInWords(paise: number): string {
  const rupees = Math.floor(Math.abs(paise) / 100);
  if (rupees === 0) return "Zero Rupees Only";

  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

  function convertNumber(n: number): string {
    if (n < 20) return ones[n]!;
    if (n < 100) return tens[Math.floor(n / 10)]! + (n % 10 !== 0 ? "-" + ones[n % 10]! : "");
    if (n < 1000) return ones[Math.floor(n / 100)]! + " Hundred" + (n % 100 !== 0 ? " and " + convertNumber(n % 100) : "");
    if (n < 100000) return convertNumber(Math.floor(n / 1000)) + " Thousand" + (n % 1000 !== 0 ? " " + convertNumber(n % 1000) : "");
    if (n < 10000000) return convertNumber(Math.floor(n / 100000)) + " Lakh" + (n % 100000 !== 0 ? " " + convertNumber(n % 100000) : "");
    return convertNumber(Math.floor(n / 10000000)) + " Crore" + (n % 10000000 !== 0 ? " " + convertNumber(n % 10000000) : "");
  }

  return `${convertNumber(rupees)} Rupees Only`;
}

/**
 * Formats integer paise to INR string (e.g. 51800 -> "₹518.00").
 */
function fmtINR(paise: number): string {
  return "₹" + (Number(paise || 0) / 100).toFixed(2);
}

/**
 * Renders an official, print-ready, GST-compliant Tax Invoice in HTML.
 */
export function renderInvoiceHtml(invoice: IInvoice): string {
  const p = invoice.provider;
  const c = invoice.customer;
  const pr = invoice.pricing;
  const tb = invoice.taxBreakdown;
  const s = invoice.serviceDetails;
  const issuedDate = new Date(invoice.issuedAt).toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

  const amountInWords = formatAmountInWords(pr.totalPaise);

  const itemsHtml = invoice.items
    .map(
      (item, idx) => `
      <tr>
        <td style="text-align: center; border-bottom: 1px solid #e5e7eb; padding: 10px 8px;">${idx + 1}</td>
        <td style="border-bottom: 1px solid #e5e7eb; padding: 10px 8px;">
          <strong>${escapeHtml(item.serviceName)}</strong><br>
          <span style="font-size: 12px; color: #6b7280;">${escapeHtml(item.taskOptionName)}</span>
        </td>
        <td style="text-align: center; border-bottom: 1px solid #e5e7eb; padding: 10px 8px; font-family: monospace;">${escapeHtml(item.hsnSacCode)}</td>
        <td style="text-align: center; border-bottom: 1px solid #e5e7eb; padding: 10px 8px;">${item.qty}</td>
        <td style="text-align: right; border-bottom: 1px solid #e5e7eb; padding: 10px 8px;">${fmtINR(item.unitPaise)}</td>
        <td style="text-align: right; border-bottom: 1px solid #e5e7eb; padding: 10px 8px;">${fmtINR(item.taxablePaise)}</td>
        <td style="text-align: right; border-bottom: 1px solid #e5e7eb; padding: 10px 8px; font-weight: 600;">${fmtINR(item.totalPaise)}</td>
      </tr>`,
    )
    .join("");

  const taxRowsHtml = tb.isInterState
    ? `
      <tr>
        <td colspan="5" style="text-align: right; padding: 6px 8px; color: #4b5563;">Integrated GST (IGST @ 18%):</td>
        <td colspan="2" style="text-align: right; padding: 6px 8px; font-weight: 600;">${fmtINR(tb.igstPaise)}</td>
      </tr>`
    : `
      <tr>
        <td colspan="5" style="text-align: right; padding: 6px 8px; color: #4b5563;">Central GST (CGST @ 9%):</td>
        <td colspan="2" style="text-align: right; padding: 6px 8px; font-weight: 600;">${fmtINR(tb.cgstPaise)}</td>
      </tr>
      <tr>
        <td colspan="5" style="text-align: right; padding: 6px 8px; color: #4b5563;">State GST (SGST @ 9%):</td>
        <td colspan="2" style="text-align: right; padding: 6px 8px; font-weight: 600;">${fmtINR(tb.sgstPaise)}</td>
      </tr>`;

  const statusBadgeColor =
    invoice.status === "PAID" ? "#15803d" : invoice.status === "REFUNDED" ? "#b91c1c" : "#b45309";
  const statusBgColor =
    invoice.status === "PAID" ? "#dcfce7" : invoice.status === "REFUNDED" ? "#fee2e2" : "#fef3c7";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Tax Invoice · ${escapeHtml(invoice.invoiceNumber)}</title>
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
      border-bottom: 2px solid #0f172a;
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
      color: #64748b;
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
      background: #0f172a;
      color: #ffffff;
      padding: 10px 8px;
      font-weight: 600;
      font-size: 12px;
      text-transform: uppercase;
    }
    .totals-table td {
      border: none;
      padding: 4px 8px;
    }
    .amount-words {
      background: #f0fdf4;
      border: 1px dashed #86efac;
      padding: 12px 16px;
      border-radius: 8px;
      font-size: 13px;
      color: #166534;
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
        <div class="brand-sub">${escapeHtml(p.legalName)} · Tax Invoice</div>
      </div>
      <div class="invoice-meta">
        <span class="invoice-tag" style="color: ${statusBadgeColor}; background: ${statusBgColor};">${escapeHtml(invoice.status)}</span>
        <div class="invoice-num">${escapeHtml(invoice.invoiceNumber)}</div>
        <div style="font-size: 13px; color: #64748b; margin-top: 4px;">Date: <strong>${issuedDate}</strong></div>
        <div style="font-size: 12px; color: #64748b;">Financial Year: <strong>${escapeHtml(invoice.financialYear)}</strong></div>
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
        <h3>Billed To (Customer Details)</h3>
        <strong>${escapeHtml(c.name)}</strong><br>
        ${c.phone ? `Phone: ${escapeHtml(c.phone)}<br>` : ""}
        ${escapeHtml(c.address)}<br>
        City: ${escapeHtml(c.city)}${c.pinCode ? ` - ${escapeHtml(c.pinCode)}` : ""}<br>
        State: ${escapeHtml(c.state || "Uttar Pradesh")} (State Code: ${escapeHtml(c.stateCode || "09")})<br>
        Booking ID: <strong>${escapeHtml(invoice.bookingId)}</strong><br>
        Service Window: ${escapeHtml(s.scheduledDate)} (${escapeHtml(s.scheduledWindow)})
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width: 5%;">#</th>
          <th style="width: 40%; text-align: left;">Service Description</th>
          <th style="width: 10%;">SAC</th>
          <th style="width: 8%;">Qty</th>
          <th style="width: 12%; text-align: right;">Rate (₹)</th>
          <th style="width: 12%; text-align: right;">Taxable (₹)</th>
          <th style="width: 13%; text-align: right;">Amount (₹)</th>
        </tr>
      </thead>
      <tbody>
        ${itemsHtml}
      </tbody>
      <tfoot>
        <tr>
          <td colspan="5" style="text-align: right; padding: 10px 8px; border-top: 1px solid #0f172a; font-weight: 600;">Taxable Subtotal:</td>
          <td colspan="2" style="text-align: right; padding: 10px 8px; border-top: 1px solid #0f172a; font-weight: 600;">${fmtINR(pr.taxableSubtotalPaise)}</td>
        </tr>
        ${taxRowsHtml}
        ${pr.discountPaise > 0 ? `
        <tr>
          <td colspan="5" style="text-align: right; padding: 4px 8px; color: #15803d;">Coupon / Pass Savings:</td>
          <td colspan="2" style="text-align: right; padding: 4px 8px; color: #15803d; font-weight: 600;">-${fmtINR(pr.discountPaise)}</td>
        </tr>` : ""}
        ${pr.serviceFeePaise > 0 ? `
        <tr>
          <td colspan="5" style="text-align: right; padding: 4px 8px; color: #4b5563;">Platform Service Fee:</td>
          <td colspan="2" style="text-align: right; padding: 4px 8px;">${fmtINR(pr.serviceFeePaise)}</td>
        </tr>` : ""}
        <tr style="background: #f8fafc; font-size: 15px;">
          <td colspan="5" style="text-align: right; padding: 12px 8px; border-top: 2px solid #0f172a; font-weight: 800;">Total (Inclusive of GST):</td>
          <td colspan="2" style="text-align: right; padding: 12px 8px; border-top: 2px solid #0f172a; font-weight: 800; color: #0f172a;">${fmtINR(pr.totalPaise)}</td>
        </tr>
      </tfoot>
    </table>

    <div class="amount-words">
      Amount in Words: <strong>${escapeHtml(amountInWords)}</strong>
    </div>

    <div class="grid-2" style="margin-top: 16px;">
      <div style="font-size: 12px; color: #4b5563; line-height: 1.5;">
        <strong>Payment Information:</strong><br>
        Payment Status: <strong>${escapeHtml(invoice.status)}</strong><br>
        Payment Mode: ${escapeHtml(invoice.paymentDetails.method || "ONLINE")}<br>
        ${invoice.paymentDetails.paymentId ? `Transaction Reference: <span style="font-family: monospace;">${escapeHtml(invoice.paymentDetails.paymentId)}</span><br>` : ""}
        ${invoice.partnerName ? `Assigned Specialist: ${escapeHtml(invoice.partnerName)}` : ""}
      </div>
      <div style="text-align: right; font-size: 12px; color: #4b5563;">
        <div style="display: inline-block; text-align: center; border: 1px dashed #cbd5e1; padding: 12px 24px; border-radius: 6px;">
          <span style="color: #0f172a; font-weight: 700;">ZoAssist Technologies Pvt Ltd</span><br>
          <span style="font-size: 11px; color: #15803d;">✔ Authorised Electronic Seal</span>
        </div>
      </div>
    </div>

    <div class="footer-notice">
      This is a digitally generated Tax Invoice issued in compliance with Section 31 of the Central Goods and Services Tax Act, 2017.<br>
      No physical signature is required. For questions or billing queries, write to care@zoassist.in or call +91 1800 200 4567.
    </div>
  </div>
</body>
</html>`;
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
