import React, { useMemo } from "react";
import { Tabs, Redirect } from "expo-router";
import { View, Text, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useQuery } from "@tanstack/react-query";
import { useAuthStore, useCartStore } from "@/store";
import { bookingApi } from "@/lib/api";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BRAND, LINE, MUTED, FloatingBottomBar } from "@/ui";
import type { Booking } from "@zoassist/shared";
import { isBookingExpired } from "@/lib/booking-status";

export default function TabsLayout() {
  const insets = useSafeAreaInsets();
  const { uid, firebaseToken, isLoading } = useAuthStore();
  const cartItems = useCartStore((s) => s.items);
  const cartItemCount = cartItems.length;

  const bottomInset = Math.max(insets.bottom, Platform.OS === "android" ? 8 : 16);

  // Active bookings count for bookings tab badge
  const { data: bookingsData } = useQuery({
    queryKey: ["bookings", uid],
    queryFn: () => bookingApi.getAll(firebaseToken!),
    enabled: Boolean(uid && firebaseToken),
    staleTime: 10_000,
  });
  const activeBookingsCount = useMemo(() => {
    const list = bookingsData?.data ?? [];
    return list.filter(
      (b: Booking) =>
        ["CONFIRMED", "PARTNER_ASSIGNED", "PARTNER_EN_ROUTE", "PARTNER_ARRIVED", "IN_PROGRESS"].includes(b.status) &&
        !isBookingExpired(b),
    ).length;
  }, [bookingsData]);

  // Home screen and tab screens will NOT open without login
  if (!isLoading && !uid) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  return (
    <View style={{ flex: 1 }}>
      <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: BRAND,
        tabBarInactiveTintColor: MUTED,
        tabBarStyle: {
          backgroundColor: "#ffffff",
          borderTopColor: LINE,
          paddingBottom: bottomInset,
          paddingTop: 8,
          height: 54 + bottomInset,
        },
        tabBarLabelStyle: {
          fontSize: 10,
          fontFamily: "Inter_600SemiBold",
          lineHeight: 14,
        },
      }}
    >
      <Tabs.Screen
        name="home"
        options={{
          title: "Home",
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons name={focused ? "home" : "home-outline"} size={size - 2} color={color} />
          ),
          tabBarLabel: ({ color, focused }) => (
            <View style={{ alignItems: "center" }}>
              <Text style={{ fontSize: 10, fontFamily: "Inter_600SemiBold", color }}>Home</Text>
              {focused ? (
                <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: BRAND, marginTop: 1 }} />
              ) : null}
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="services"
        options={{
          title: "Categories",
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons name={focused ? "grid" : "grid-outline"} size={size - 2} color={color} />
          ),
          tabBarLabel: ({ color, focused }) => (
            <View style={{ alignItems: "center" }}>
              <Text style={{ fontSize: 10, fontFamily: "Inter_600SemiBold", color }}>Categories</Text>
              {focused ? (
                <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: BRAND, marginTop: 1 }} />
              ) : null}
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="cart"
        options={{
          title: "Cart",
          tabBarIcon: ({ color, focused, size }) => (
            <View style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
              <Ionicons name={focused ? "cart" : "cart-outline"} size={size - 2} color={color} />
              {cartItemCount > 0 && (
                <View
                  style={{
                    position: "absolute",
                    top: -4,
                    right: -8,
                    backgroundColor: BRAND,
                    borderRadius: 9,
                    minWidth: 18,
                    height: 18,
                    alignItems: "center",
                    justifyContent: "center",
                    paddingHorizontal: 4,
                    borderWidth: 1.5,
                    borderColor: "#FFFFFF",
                  }}
                >
                  <Text
                    style={{
                      color: "#FFFFFF",
                      fontSize: 9,
                      fontWeight: "700",
                      textAlign: "center",
                      lineHeight: 12,
                    }}
                  >
                    {cartItemCount > 99 ? "99+" : cartItemCount}
                  </Text>
                </View>
              )}
            </View>
          ),
          tabBarLabel: ({ color, focused }) => (
            <View style={{ alignItems: "center" }}>
              <Text style={{ fontSize: 10, fontFamily: "Inter_600SemiBold", color }}>Cart</Text>
              {focused ? (
                <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: BRAND, marginTop: 1 }} />
              ) : null}
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="bookings"
        options={{
          title: "Bookings",
          tabBarIcon: ({ color, focused, size }) => (
            <View style={{ width: 28, height: 28, alignItems: "center", justifyContent: "center" }}>
              <Ionicons name={focused ? "calendar" : "calendar-outline"} size={size - 2} color={color} />
              {activeBookingsCount > 0 && (
                <View
                  style={{
                    position: "absolute",
                    top: -4,
                    right: -8,
                    backgroundColor: "#0D5C58",
                    borderRadius: 9,
                    minWidth: 18,
                    height: 18,
                    alignItems: "center",
                    justifyContent: "center",
                    paddingHorizontal: 4,
                    borderWidth: 1.5,
                    borderColor: "#FFFFFF",
                  }}
                >
                  <Text
                    style={{
                      color: "#FFFFFF",
                      fontSize: 9,
                      fontWeight: "700",
                      textAlign: "center",
                      lineHeight: 12,
                    }}
                  >
                    {activeBookingsCount}
                  </Text>
                </View>
              )}
            </View>
          ),
          tabBarLabel: ({ color, focused }) => (
            <View style={{ alignItems: "center" }}>
              <Text style={{ fontSize: 10, fontFamily: "Inter_600SemiBold", color }}>Bookings</Text>
              {focused ? (
                <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: BRAND, marginTop: 1 }} />
              ) : null}
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="account"
        options={{
          title: "Profile",
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons name={focused ? "person" : "person-outline"} size={size - 2} color={color} />
          ),
          tabBarLabel: ({ color, focused }) => (
            <View style={{ alignItems: "center" }}>
              <Text style={{ fontSize: 10, fontFamily: "Inter_600SemiBold", color }}>Profile</Text>
              {focused ? (
                <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: BRAND, marginTop: 1 }} />
              ) : null}
            </View>
          ),
        }}
      />
    </Tabs>
    <FloatingBottomBar />
  </View>
  );
}
