# ZoAssist Engineering Documentation

This directory is the shared engineering reference for the ZoAssist platform. It
covers the current architecture, customer experience requirements, and
production operations.

## Documentation map

| Document | Primary audience | Use it for |
| :--- | :--- | :--- |
| [Architecture & Threat Model](./architecture-and-threat-model.md) | Engineering, security, and technical leadership | Service boundaries, trust assumptions, pricing integrity, and security controls |
| [UX Audit & Journey Mapping](./ux-audit-and-journey-mapping.md) | Product, design, and mobile engineering | Customer journeys, serviceability expectations, and experience backlog |
| [Production Deployment & Launch Checklist](./production-deployment-and-launch-checklist.md) | Platform, backend, and operations | Environment configuration, release gates, monitoring, rollback, and launch sign-off |

## How to use these documents

- Treat implementation and automated test results as the source of truth for
  current-state claims.
- Treat recommendations and launch gates as controlled work items; do not mark
  them complete without an owner and evidence.
- Do not place credentials, customer data, payment information, or production
  connection strings in documentation.
- Update the relevant document in the same change as an architectural,
  operational, or customer-facing behavior change.

## Terminology

- **Customer**: the person booking a service.
- **Service professional**: the partner fulfilling a booking.
- **Service area**: an operational geography where a service is available.
- **Quote**: a time-bound, server-generated commercial offer.
- **Operations portal**: the authenticated interface used by internal teams to
  manage catalogue, pricing, bookings, partners, and support.

## Document control

The documents are engineering baselines, not contractual commitments. Product,
legal, finance, and operations owners must approve customer-facing terms,
pricing policy, tax treatment, service-level commitments, and launch scope before
external publication.
