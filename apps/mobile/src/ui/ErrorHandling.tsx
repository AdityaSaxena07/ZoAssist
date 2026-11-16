import React, { Component, type ReactNode } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppError, normalizeError } from "@/lib/errors";
import { BRAND, INK, LINE, MUTED, SURFACE } from "./tokens";

const FONT_BOLD = "Inter_700Bold";
const FONT_SEMIBOLD = "Inter_600SemiBold";
const FONT_REGULAR = "Inter_400Regular";

// ─── 1. Inline Accessible Error Banner ─────────────────────────────────────────

interface ErrorBannerProps {
  error: unknown;
  onRetry?: () => void;
  retryLabel?: string;
  style?: any;
}

export function ZAErrorBanner({ error, onRetry, retryLabel, style }: ErrorBannerProps) {
  if (!error) return null;

  const appError = normalizeError(error);
  const actionText = retryLabel || appError.actionLabel || "Try Again";

  return (
    <View
      style={[styles.bannerContainer, style]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <View style={styles.bannerIconWrap}>
        <Ionicons name="alert-circle" size={18} color="#DC2626" />
      </View>
      <View style={styles.bannerTextWrap}>
        <Text style={styles.bannerMessage}>{appError.userMessage}</Text>
      </View>
      {onRetry && (
        <TouchableOpacity
          style={styles.bannerActionBtn}
          onPress={onRetry}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel={actionText}
        >
          <Text style={styles.bannerActionText}>{actionText}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

// ─── 2. Full-Screen Calm Recovery View ─────────────────────────────────────────

interface FullScreenErrorProps {
  error: unknown;
  onRetry?: () => void;
  retryLabel?: string;
  title?: string;
}

export function ZAFullScreenError({
  error,
  onRetry,
  retryLabel = "Try Again",
  title = "Something went wrong",
}: FullScreenErrorProps) {
  const appError = normalizeError(error);

  return (
    <SafeAreaView style={styles.fullScreenContainer} edges={["top", "bottom"]}>
      <View style={styles.fullScreenContent}>
        <View style={styles.iconCircle}>
          <Ionicons
            name={appError.code === "OFFLINE" ? "cloud-offline-outline" : "alert-circle-outline"}
            size={40}
            color={BRAND}
          />
        </View>

        <Text style={styles.fullScreenTitle}>
          {appError.code === "OFFLINE" ? "You're Offline" : title}
        </Text>

        <Text style={styles.fullScreenMessage}>{appError.userMessage}</Text>

        {/* Support Correlation Reference */}
        <Text style={styles.correlationText}>
          Reference: <Text style={{ fontFamily: FONT_SEMIBOLD }}>{appError.correlationId}</Text>
        </Text>

        {onRetry && (
          <TouchableOpacity
            style={styles.primaryRetryBtn}
            onPress={onRetry}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityLabel={retryLabel}
          >
            <Ionicons name="refresh" size={17} color="#FFFFFF" style={{ marginRight: 6 }} />
            <Text style={styles.primaryRetryBtnText}>{retryLabel}</Text>
          </TouchableOpacity>
        )}
      </View>
    </SafeAreaView>
  );
}

// ─── 3. Root React Error Boundary ─────────────────────────────────────────────

interface ErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: unknown;
}

export class ZAErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { hasError: true, error };
  }

  override componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    // Log internal diagnostics safely without exposing stack traces to UI
    if (typeof console !== "undefined" && console.error) {
      console.error("[ZAErrorBoundary] Caught unexpected crash:", error.message, errorInfo.componentStack);
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  override render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }
      return (
        <ZAFullScreenError
          error={this.state.error}
          onRetry={this.handleReset}
          retryLabel="Reload App"
          title="Unexpected Issue"
        />
      );
    }

    return this.props.children;
  }
}

const styles = StyleSheet.create({
  // Banner
  bannerContainer: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FECACA",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  bannerIconWrap: {
    alignItems: "center",
    justifyContent: "center",
  },
  bannerTextWrap: {
    flex: 1,
  },
  bannerMessage: {
    fontSize: 12.5,
    fontFamily: FONT_REGULAR,
    color: "#991B1B",
    lineHeight: 17,
  },
  bannerActionBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    backgroundColor: "#FEE2E2",
  },
  bannerActionText: {
    fontSize: 11.5,
    fontFamily: FONT_BOLD,
    color: "#B91C1C",
  },

  // Full Screen
  fullScreenContainer: {
    flex: 1,
    backgroundColor: SURFACE,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  fullScreenContent: {
    alignItems: "center",
    maxWidth: 340,
    width: "100%",
  },
  iconCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: "#E6F4F1",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
  },
  fullScreenTitle: {
    fontSize: 20,
    fontFamily: FONT_BOLD,
    color: INK,
    textAlign: "center",
    marginBottom: 8,
  },
  fullScreenMessage: {
    fontSize: 13.5,
    fontFamily: FONT_REGULAR,
    color: MUTED,
    textAlign: "center",
    lineHeight: 20,
    marginBottom: 16,
  },
  correlationText: {
    fontSize: 11,
    fontFamily: FONT_REGULAR,
    color: "#94A3B8",
    marginBottom: 24,
  },
  primaryRetryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: BRAND,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
    minHeight: 46,
    width: "100%",
  },
  primaryRetryBtnText: {
    fontSize: 14.5,
    fontFamily: FONT_BOLD,
    color: "#FFFFFF",
  },
});
