// ─── Enums / literal union types ──────────────────────────────────────────────

export type BookingStatus =
  | "PENDING_PAYMENT"
  | "CONFIRMED"
  | "PARTNER_ASSIGNED"
  | "PARTNER_EN_ROUTE"
  | "PARTNER_ARRIVED"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "CANCELLED"
  | "ASSIGNMENT_FAILED"
  | "REFUND_PENDING"
  | "REFUNDED";

export type PaymentStatus =
  | "ORDER_CREATED"
  | "AUTHORIZED"
  | "CAPTURED"
  | "FAILED"
  | "REFUNDED";

export type AssignmentStatus =
  | "ASSIGNED"
  | "ACCEPTED"
  | "EN_ROUTE"
  | "ARRIVED"
  | "IN_PROGRESS"
  | "COMPLETION_REQUESTED"
  | "COMPLETED"
  | "REJECTED"
  | "CANCELLED";

export type PartnerVerificationStatus =
  | "DRAFT"
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "ADDITIONAL_INFO_REQUIRED"
  | "APPROVED"
  | "REJECTED"
  | "SUSPENDED";

export type SupportTicketStatus =
  | "OPEN"
  | "IN_PROGRESS"
  | "WAITING_ON_CUSTOMER"
  | "RESOLVED"
  | "CLOSED";

export type SupportTicketCategory =
  | "BOOKING_PROBLEM"
  | "LATE_ARRIVAL"
  | "NO_SHOW"
  | "SERVICE_QUALITY"
  | "PAYMENT_REFUND"
  | "CANCELLATION"
  | "SAFETY"
  | "ACCOUNT"
  | "OTHER";

export type SupportTicketPriority = "NORMAL" | "HIGH" | "URGENT";

export type LocationSessionStatus = "ACTIVE" | "EXPIRED" | "STOPPED";

export type ServiceAreaStatus = "active" | "coming_soon" | "paused";

export type TaskOptionType = "size" | "quantity" | "boolean";

export type RecurringPlanStatus =
  | "PENDING_ACTIVATION"
  | "ACTIVE"
  | "PAUSED"
  | "CANCELLED"
  | "EXPIRED";

export type RefundStatus =
  | "REQUESTED"
  | "UNDER_REVIEW"
  | "APPROVED"
  | "PROCESSING"
  | "COMPLETED"
  | "REJECTED";

export type WaitlistStatus = "REGISTERED" | "NOTIFIED" | "CONVERTED";

// ─── Geo ──────────────────────────────────────────────────────────────────────

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface BoundingBox {
  swLat: number;
  swLng: number;
  neLat: number;
  neLng: number;
}

// ─── Service catalogue ────────────────────────────────────────────────────────

export type PricingModel = "FIXED_TASK" | "HOURLY" | "QUANTITY_UNIT" | "HYBRID";

export interface ServiceCategory {
  id: string;
  slug: string;
  displayName: string;
  imageUrl: string | null;
  icon?: string;
  bg?: string;
  isActive: boolean;
  sortOrder: number;
}

export interface TaskOption {
  id: string;
  serviceId: string;
  name: string;
  description: string;
  unitPaise: number;
  optionType: TaskOptionType;
  minQty: number;
  maxQty: number;
  isActive: boolean;
}

export interface AddOn {
  id: string;
  serviceId: string;
  name: string;
  description: string;
  unitPaise: number;
  isActive: boolean;
}

export interface ServiceDefinition {
  id: string;
  slug: string;
  categoryId: string;
  name: string;
  description: string;
  inclusions: string[];
  exclusions: string[];
  imageUrl: string | null;
  pricingModel?: PricingModel;
  unitLabel?: string;
  badgeEmoji?: string;
  scope?: string;
  minUnits?: number;
  billingIncrementMinutes?: number;
  baseFeePaise?: number;
  sortOrder?: number;
  isActive: boolean;
  isDraftOnly: boolean;
  taskOptions: TaskOption[];
  addOns: AddOn[];
  supplyInfo: string;
  cancellationPolicy: string;
}

export interface Bundle {
  id: string;
  name: string;
  description: string;
  serviceIds: string[];
  discountPaise: number;
  minOrderPaise: number;
  pricePaise?: number;
  originalPricePaise?: number;
  badgeText?: string;
  isActive: boolean;
}

// ─── Service area & availability ──────────────────────────────────────────────

export interface LocalityConfig {
  name: string;
  pinCode?: string;
  isActive: boolean;
  isPaused?: boolean;
  serviceIds?: string[];
}

export interface AreaPricingOverride {
  serviceId: string;
  taskOptionId?: string;
  unitPaise: number;
}

export interface ServiceArea {
  id: string;
  cityId: string;
  displayName: string;
  state?: string | undefined;
  stateActive?: boolean | undefined;
  region?: string | undefined;
  regionActive?: boolean | undefined;
  isActive: boolean;
  isPaused: boolean;
  boundingBox: BoundingBox;
  serviceIds: string[];
  localities?: LocalityConfig[] | undefined;
  pricingOverrides?: AreaPricingOverride[] | undefined;
  launchedAt: string | null;
}

export interface AuditLogEntry {
  id: string;
  adminUid: string;
  adminEmail?: string | undefined;
  action: string;
  entityType: string;
  entityId: string;
  changes: { before?: unknown; after?: unknown };
  timestamp: string;
}

export interface ServiceabilityResult {
  isServiceable: boolean;
  comingSoon: boolean;
  isPaused: boolean;
  serviceArea: ServiceArea | null;
  message: string;
  state?: string | undefined;
  region?: string | undefined;
  stateActive?: boolean | undefined;
  regionActive?: boolean | undefined;
}

export interface AvailabilitySlot {
  id: string;
  serviceAreaId: string;
  date: string; // ISO date "YYYY-MM-DD"
  windowStart: string; // "HH:MM"
  windowEnd: string; // "HH:MM"
  capacity: number;
  bookedCount: number;
  isActive: boolean;
}

// ─── Pricing & quotes ─────────────────────────────────────────────────────────

export interface CartItem {
  serviceId: string;
  taskOptionId: string;
  qty: number;
  addOnIds: string[];
}

export interface QuoteItem {
  serviceId: string;
  serviceName: string;
  taskOptionId: string;
  taskOptionName: string;
  qty: number;
  unitPaise: number;
  subtotalPaise: number;
  addOns: Array<{ id: string; name: string; unitPaise: number }>;
}

export interface PriceQuote {
  quoteId: string;
  serviceAreaId: string;
  items: QuoteItem[];
  subtotalPaise: number;
  discountPaise: number;
  serviceFeePaise: number;
  totalPaise: number;
  appliedCoupon?: { code: string; discountPaise: number } | null;
  appliedPool?: PoolQuoteDetail | null;
  currency: "INR";
  quoteToken: string;
  expiresAt: string; // ISO datetime
}

// ─── Addresses ────────────────────────────────────────────────────────────────

export interface SavedAddress {
  id: string;
  label: "Home" | "Work" | "Other" | string;
  flatOrHouse: string;
  societyOrBuilding: string;
  streetAddress?: string;
  locality: string;
  city: string;
  state: string;
  pinCode: string;
  countryCode?: string;
  landmark: string;
  latitude: number;
  longitude: number;
  isDefault: boolean;
  gateInstructions?: string;
  serviceInstructions: string;
  contactName?: string;
  contactPhone?: string;
  bookingFor?: "SELF" | "SOMEONE_ELSE";
}

// ─── User profile ─────────────────────────────────────────────────────────────

export interface UserProfile {
  uid: string;
  displayName: string;
  phone: string;
  email: string | null;
  fcmTokens: string[];
  savedAddresses: SavedAddress[];
  notificationPreferences: NotificationPreferences;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationPreferences {
  bookingUpdates: boolean;
  promotions: boolean;
  reminders: boolean;
  push: boolean;
  sms: boolean;
  whatsapp?: boolean;
  email: boolean;
}

export type InAppNotificationType =
  | "BOOKING_CONFIRMED"
  | "PARTNER_ASSIGNED"
  | "PARTNER_EN_ROUTE"
  | "PARTNER_ARRIVED"
  | "JOB_STARTED"
  | "JOB_COMPLETED"
  | "BOOKING_CANCELLED"
  | "REFUND_PROCESSED"
  | "SAFETY_ALERT"
  | "PROMOTION"
  | "SYSTEM";

export interface InAppNotification {
  id: string;
  recipientUid: string;
  type: InAppNotificationType;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  read: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface NotificationsFeedResponse {
  data: InAppNotification[];
  meta: {
    unreadCount: number;
    total: number;
    limit: number;
    skip: number;
  };
}

// ─── Booking ──────────────────────────────────────────────────────────────────

export interface BookingItem {
  serviceId: string;
  serviceName: string;
  taskOptionId: string;
  taskOptionName: string;
  qty: number;
  unitPaise: number;
  totalPaise: number;
  addOns: Array<{ id: string; name: string; unitPaise: number }>;
}

export interface Booking {
  id: string;
  bookingId: string;
  customerUid: string;
  serviceAreaId: string;
  items: BookingItem[];
  address: SavedAddress;
  scheduledDate: string;
  scheduledWindowStart: string;
  scheduledWindowEnd: string;
  originalScheduledWindowEnd?: string | null | undefined;
  totalExtensionMinutes?: number | undefined;
  extensions?: any[] | undefined;
  startOtp?: string | null | undefined;
  endOtp?: string | null | undefined;
  estimatedArrivalMinutes?: number | null | undefined;
  availabilitySlotId: string;
  subtotalPaise: number;
  discountPaise: number;
  serviceFeePaise: number;
  totalPaise: number;
  currency: "INR";
  status: BookingStatus;
  bookingType?: "INSTANT" | "SCHEDULED" | undefined;
  isInstant?: boolean | undefined;
  rescheduledAt?: string | undefined;
  rescheduleCount?: number | undefined;
  assignedPartner?: {
    partnerUid?: string | null | undefined;
    name?: string | null | undefined;
    phone?: string | null | undefined;
    rating?: number | null | undefined;
    avatarUrl?: string | null | undefined;
    verificationStatus?: string | null | undefined;
  } | null | undefined;
  quoteId: string;
  specialInstructions: string;
  createdAt: string;
  updatedAt: string;
  hasReview?: boolean;
  cancellationDetails?: {
    cancelledAt?: string | null | undefined;
    cancelledBy?: string | null | undefined;
    cancellationTier?: "TIER_1" | "TIER_2" | "TIER_3" | "TIER_4" | "WAIVED" | null | undefined;
    cancellationFeePaise?: number | undefined;
    refundAmountPaise?: number | undefined;
    refundId?: string | null | undefined;
    refundStatus?: "NONE" | "PROCESSING" | "COMPLETED" | "FAILED" | undefined;
    reason?: string | undefined;
    creditNoteNumber?: string | null | undefined;
  } | null | undefined;
}

// ─── Payment ──────────────────────────────────────────────────────────────────

export interface Payment {
  bookingId: string;
  customerUid: string;
  provider: "razorpay";
  providerOrderId: string | null;
  providerPaymentId: string | null;
  amountPaise: number;
  currency: "INR";
  status: PaymentStatus;
}

// ─── Assignment ───────────────────────────────────────────────────────────────

export interface AssignmentStatusHistory {
  status: AssignmentStatus;
  changedBy: string;
  changedAt: string;
  note: string;
}

export interface Assignment {
  id: string;
  assignmentId: string;
  bookingId: string;
  partnerUid: string;
  status: AssignmentStatus;
  statusHistory: AssignmentStatusHistory[];
}

// ─── Support ──────────────────────────────────────────────────────────────────

export interface SupportTicket {
  id: string;
  ticketId: string;
  customerUid: string;
  bookingId: string | null;
  category: SupportTicketCategory;
  subject: string;
  description: string;
  priority: SupportTicketPriority;
  status: SupportTicketStatus;
  createdAt: string;
  updatedAt: string;
}

// ─── Review ───────────────────────────────────────────────────────────────────

export interface Review {
  id: string;
  bookingId: string;
  customerUid: string;
  rating: 1 | 2 | 3 | 4 | 5;
  text: string;
  issueCategories: string[];
  isPublished: boolean;
  createdAt: string;
}

// ─── Waitlist ─────────────────────────────────────────────────────────────────

export interface WaitlistRegistration {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  city: string;
  locality: string;
  pinCode: string | null;
  consentGiven: boolean;
  status: WaitlistStatus;
  createdAt: string;
}

// ─── Authentication & Session Types ──────────────────────────────────────────

export type UserRole = "CUSTOMER" | "PARTNER" | "ADMIN" | "DISPATCHER";

export interface UserProfileSummary {
  uid: string;
  phone: string;
  displayName: string;
  email?: string | null;
  role: UserRole;
  isPhoneVerified: boolean;
  avatarUrl?: string | null;
  householdId?: string | null;
  isPrimaryAccount?: boolean;
}

export interface HouseholdProfileSummary {
  uid: string;
  displayName: string;
  isPrimaryAccount: boolean;
  phone: string;
  profileType?: "INDIVIDUAL" | "FAMILY_MEMBER";
}

export interface AuthSession {
  token: string;
  refreshToken?: string;
  expiresAt: number;
  user: UserProfileSummary;
  sessionId?: string;
  deviceId?: string;
  requiresProfileSelection?: boolean;
  availableProfiles?: HouseholdProfileSummary[];
}

export type PromotionalEligibilityScope = "ACCOUNT" | "HOUSEHOLD" | "CAMPAIGN";
export type DeviceSelectionPolicy = "FIRST_ELIGIBLE_DEVICE" | "ACTIVITY_BASED";

export interface PromotionalDeviceEligibilityRecord {
  id?: string;
  scope: PromotionalEligibilityScope;
  scopeId: string;
  campaignId?: string | null;
  designatedDeviceId: string;
  policy: DeviceSelectionPolicy;
  assignedAt: string;
  lastReassignedAt?: string | null;
  reassignmentCount: number;
  status: "ACTIVE" | "PENDING_APPROVAL" | "SUSPENDED";
}

export interface OtpRequestPayload {
  phone: string;
  countryCode?: string; // Default: "+91"
}

export interface OtpVerifyPayload {
  phone: string;
  otp: string;
  countryCode?: string;
  displayName?: string;
}

export interface OtpRequestResult {
  phone: string;
  cooldownSeconds: number;
  expiresInSeconds: number;
  isTestMode?: boolean;
  devOtp?: string;
}

// ─── Geo & Mapping Provider Abstraction ────────────────────────────────────────

export interface GeoPlace {
  id: string;
  title: string;
  subtitle: string;
  latitude: number;
  longitude: number;
  locality: string;
  city: string;
  state: string;
  pinCode: string;
  countryCode: string;
}

export interface ReverseGeocodeResult {
  formattedAddress: string;
  locality: string;
  city: string;
  state: string;
  pinCode: string;
  countryCode: string;
  latitude: number;
  longitude: number;
}



// ─── Coupons & Promotions ─────────────────────────────────────────────────────

export type DiscountType = "PERCENTAGE" | "FIXED_AMOUNT";

export interface Coupon {
  id: string;
  code: string;
  description: string;
  discountType: DiscountType;
  discountValue: number; // e.g. 20 (for 20%) or 5000 (for ₹50)
  minBasketPaise: number;
  maxDiscountPaise?: number; // Cap for percentage discounts
  applicableServiceIds?: string[];
  applicableCategoryIds?: string[];
  applicableCityIds?: string[];
  startsAt: string;
  expiresAt: string;
  maxRedemptionsTotal?: number;
  maxRedemptionsPerUser: number;
  isActive: boolean;
}

export interface CouponValidationResult {
  isValid: boolean;
  code: string;
  discountPaise: number;
  message?: string;
  coupon?: Coupon;
}

export interface PromotionBanner {
  id: string;
  title: string;
  subtitle?: string;
  imageUrl: string;
  deepLink: string; // e.g. "/service/utensil-washing" or "/plans/kitchen"
  badgeText?: string;
  bgColor?: string;
  targetCityIds?: string[];
  sortOrder: number;
  isActive: boolean;
  startsAt?: string;
  expiresAt?: string;
}

// ─── Subscriptions & Recurring Plans ──────────────────────────────────────────

export type PlanBillingFrequency = "DAILY" | "WEEKLY" | "FORTNIGHTLY" | "MONTHLY";

export interface ServicePlan {
  id: string;
  slug?: string;
  serviceId?: string;
  name: string;
  tagline?: string;
  description: string;
  frequency?: PlanBillingFrequency;
  billingFrequency?: PlanBillingFrequency | string;
  pricePaise: number;
  originalPricePaise?: number;
  billingInterval?: "WEEKLY" | "MONTHLY";
  visitsPerCycle?: number;
  totalVisits?: number;
  visitDurationMinutes?: number;
  savingsPercent?: number;
  includedServiceIds?: string[];
  includedTasks?: string[];
  preferredTimeSlots?: string[];
  badgeText?: string;
  features?: string[];
  isActive: boolean;
}

export interface Subscription {
  id: string;
  subscriptionId: string;
  customerUid: string;
  planId: string;
  planName: string;
  serviceAreaId: string;
  address: SavedAddress;
  frequency: PlanBillingFrequency;
  serviceDays: string[]; // e.g. ["MON", "WED", "FRI"]
  preferredWindowStart: string; // "09:00"
  preferredWindowEnd: string; // "12:00"
  status: RecurringPlanStatus;
  startDate: string;
  nextBillingDate: string;
  renewalPricePaise: number;
  visitsRemainingInCycle: number;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledVisit {
  id: string;
  subscriptionId: string;
  customerUid: string;
  scheduledDate: string;
  windowStart: string;
  windowEnd: string;
  status: "SCHEDULED" | "COMPLETED" | "SKIPPED" | "CANCELLED";
  assignedPartnerUid?: string;
  bookingId?: string;
}

// ─── Recurring ────────────────────────────────────────────────────────────────

export interface RecurringPlan {
  id: string;
  uid: string;
  serviceIds: string[];
  frequency: "weekly" | "fortnightly" | "monthly";
  serviceDays: string[];
  startDate: string;
  billingInterval: "monthly";
  status: RecurringPlanStatus;
  cancellationPolicy: string;
  missedVisitPolicy: string;
  isEnabled: boolean;
}

// ─── API response wrappers ────────────────────────────────────────────────────

export interface ApiSuccess<T> {
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiError {
  error: string;
  code?: string;
  details?: Record<string, unknown>;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

// ─── Hyperlocal Demand Pooling & Dynamic Pricing ─────────────────────────────

export type PoolTargetType = "SOCIETY" | "LOCALITY" | "ZONE" | "CITY";

export type PoolStatus = "UPCOMING" | "ACTIVE" | "LOCKED" | "COMPLETED" | "CANCELLED";

export type PoolCommitmentStatus = "COMMITTED" | "CONFIRMED" | "WAITLISTED" | "FULFILLED" | "CANCELLED";

export interface PoolTier {
  minParticipants: number;
  maxParticipants?: number | null;
  unitPaise: number;
  discountPercent?: number;
  label: string;
}

export interface DemandPool {
  id?: string;
  _id?: string;
  poolId: string;
  title: string;
  description: string;
  serviceId: string;
  serviceName: string;
  taskOptionId?: string;
  taskOptionName?: string;
  baseUnitPaise: number;
  targetType: PoolTargetType;
  targetValue: string; // e.g. "Purvanchal Royal City", "Sector Chi 4", "Gaur City"
  targetLocality?: string;
  targetCity?: string;
  serviceAreaId: string;
  location?: {
    type: "Point";
    coordinates: [number, number]; // [lng, lat]
  };
  radiusKm?: number;
  tiers: PoolTier[];
  currentParticipants: number;
  maxCapacity: number;
  prioritySlotFeePaise: number;
  serviceWindowStart: string; // "YYYY-MM-DD"
  serviceWindowEnd: string; // "YYYY-MM-DD"
  commitmentDeadline: string; // ISO date-time string
  status: PoolStatus;
  imageUrl?: string | null;
  tags: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface PoolQuoteDetail {
  poolId: string;
  poolTitle: string;
  tierIndex: number;
  tierLabel: string;
  originalUnitPaise: number;
  discountedUnitPaise: number;
  savingsPaise: number;
  isPrioritySlot: boolean;
  prioritySlotFeePaise: number;
}

export interface PoolCommitment {
  id: string;
  poolId: string;
  customerUid: string;
  customerName: string;
  customerPhone: string;
  address: SavedAddress;
  isPrioritySlot: boolean;
  preferredTimeSlot?: string;
  committedTierIndex: number;
  committedPricePaise: number;
  currentPricePaise: number;
  finalPricePaise?: number;
  rebatePaise?: number;
  status: PoolCommitmentStatus;
  bookingId?: string | null;
  joinedAt: string;
}

// ─── Gated Society & Visitor Gate Pass ────────────────────────────────────────

export type GateEntrySystem = "MY_GATE" | "NO_BROKER_HOOD" | "APNA_COMPLEX" | "MANUAL" | "NONE";
export type SocietyPassStatus = "PRE_APPROVED" | "GATE_CLEARED" | "EXPIRED";

export interface SocietyPass {
  passId: string;
  bookingId: string;
  customerUid: string;
  partnerUid?: string | null;
  partnerName?: string | null;
  partnerPhone?: string | null;
  societyId: string;
  societyName: string;
  gateEntrySystem: GateEntrySystem;
  gatePassCode: string; // 6-digit numeric string
  towerOrBlock?: string | null;
  flatNumber: string;
  residentName: string;
  residentPhone?: string | null;
  gateInstructions?: string | null;
  status: SocietyPassStatus;
  gateClearedAt?: string | null;
  validFrom: string;
  validUntil: string;
  createdAt: string;
  updatedAt: string;
}

