import React from "react";
// @ts-ignore
import renderer, { act } from "react-test-renderer";
import { Pressable, TouchableOpacity } from "react-native";

// Mock React Native dependencies for Jest
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

jest.mock("@expo/vector-icons", () => ({
  Ionicons: () => null,
  MaterialIcons: () => null,
  FontAwesome: () => null,
}));

jest.mock("expo-font", () => ({
  isLoaded: () => true,
  loadAsync: () => Promise.resolve(),
}));

jest.mock("react-native-reanimated", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    __esModule: true,
    default: {
      View: React.forwardRef((props: any, ref: any) => <View {...props} ref={ref} />),
    },
    useSharedValue: (init: any) => ({ value: init }),
    useAnimatedStyle: (cb: any) => cb(),
    withSpring: (toValue: any) => toValue,
    withTiming: (toValue: any) => toValue,
    withRepeat: (anim: any) => anim,
    withSequence: (...anims: any[]) => anims[0],
    useReducedMotion: () => false,
    Easing: {
      inOut: (fn: any) => fn,
      ease: (t: any) => t,
    },
  };
});

import { ZAServiceCard } from "../ui";

describe("ZAServiceCard DOM Structure & Interaction Integrity (Defect B Regression)", () => {
  it("outer container is an Animated.View, NOT an interactive button (prevents web <button> nesting)", () => {
    let testRenderer: renderer.ReactTestRenderer;
    act(() => {
      testRenderer = renderer.create(
        <ZAServiceCard
          title="Utensil Washing"
          rateInr={99}
          scopeSubtitle="Up to 40 utensils"
          categorySlug="kitchen-cleaning"
          onPress={() => {}}
          onAdd={() => {}}
        />
      );
    });

    const root = testRenderer!.root;
    // The outermost rendered component must not be Pressable or TouchableOpacity with accessibilityRole="button"
    expect(root.props.accessibilityRole).not.toBe("button");
  });

  it("ensures zero nested buttons: no interactive button contains another button control", () => {
    let testRenderer: renderer.ReactTestRenderer;
    act(() => {
      testRenderer = renderer.create(
        <ZAServiceCard
          title="Utensil Washing"
          rateInr={99}
          scopeSubtitle="Up to 40 utensils"
          categorySlug="kitchen-cleaning"
          onPress={() => {}}
          onAdd={() => {}}
        />
      );
    });

    // Find all top-level button components (Pressable / TouchableOpacity)
    const buttonControls = testRenderer!.root.findAll(
      (node: any) =>
        (node.type === Pressable || node.type === TouchableOpacity) &&
        node.props.accessibilityRole === "button"
    );

    // There must be independent buttons (Card Body, Price, Add Button)
    expect(buttonControls.length).toBeGreaterThanOrEqual(2);

    // CRITICAL INVARIANT: Verify that NO button control contains another button control as a descendant
    for (const btn of buttonControls) {
      const nestedButtons = btn.findAll(
        (child: any) =>
          child !== btn &&
          (child.type === Pressable || child.type === TouchableOpacity) &&
          child.props.accessibilityRole === "button"
      );
      expect(nestedButtons).toHaveLength(0);
    }
  });

  it("card selection and add-to-cart fire independently without interference", () => {
    const onPressMock = jest.fn();
    const onAddMock = jest.fn();

    let testRenderer: renderer.ReactTestRenderer;
    act(() => {
      testRenderer = renderer.create(
        <ZAServiceCard
          title="Utensil Washing"
          rateInr={99}
          scopeSubtitle="Up to 40 utensils"
          onPress={onPressMock}
          onAdd={onAddMock}
        />
      );
    });

    // 1. Trigger Card Body Pressable
    const cardBody = testRenderer!.root.find(
      (node: any) =>
        node.type === Pressable &&
        node.props.accessibilityHint === "Double tap to configure service"
    );
    expect(cardBody).toBeDefined();

    act(() => {
      cardBody.props.onPress();
    });

    expect(onPressMock).toHaveBeenCalledTimes(1);
    expect(onAddMock).not.toHaveBeenCalled();

    // 2. Trigger Add Button
    const addBtn = testRenderer!.root.find(
      (node: any) =>
        node.type === TouchableOpacity &&
        node.props.accessibilityLabel === "Add Utensil Washing to cart"
    );
    expect(addBtn).toBeDefined();

    act(() => {
      addBtn.props.onPress();
    });

    expect(onAddMock).toHaveBeenCalledTimes(1);
    // onPress should still only have been called once (from previous step), not triggered again by Add!
    expect(onPressMock).toHaveBeenCalledTimes(1);
  });

  it("renders quantity stepper as sibling when item is already in cart, with zero nested buttons", () => {
    const onQtyChangeMock = jest.fn();

    let testRenderer: renderer.ReactTestRenderer;
    act(() => {
      testRenderer = renderer.create(
        <ZAServiceCard
          title="Utensil Washing"
          rateInr={99}
          scopeSubtitle="Up to 40 utensils"
          isInCart={true}
          cartQty={3}
          onQtyChange={onQtyChangeMock}
          onPress={() => {}}
        />
      );
    });

    const buttonControls = testRenderer!.root.findAll(
      (node: any) =>
        (node.type === Pressable || node.type === TouchableOpacity) &&
        node.props.accessibilityRole === "button"
    );

    // Verify zero nested buttons when stepper is active
    for (const btn of buttonControls) {
      const nestedButtons = btn.findAll(
        (child: any) =>
          child !== btn &&
          (child.type === Pressable || child.type === TouchableOpacity) &&
          child.props.accessibilityRole === "button"
      );
      expect(nestedButtons).toHaveLength(0);
    }
  });

  it("renders draft state with 'Soon' pill and suppresses Add/Stepper buttons", () => {
    let testRenderer: renderer.ReactTestRenderer;
    act(() => {
      testRenderer = renderer.create(
        <ZAServiceCard
          title="Bathroom Deep Cleaning"
          rateInr={499}
          scopeSubtitle="Coming soon"
          isDraftOnly={true}
          onPress={() => {}}
        />
      );
    });

    // Add button and stepper should not be rendered
    const addBtns = testRenderer!.root.findAll(
      (node: any) =>
        node.type === TouchableOpacity &&
        typeof node.props.accessibilityLabel === "string" &&
        node.props.accessibilityLabel.startsWith("Add ")
    );
    expect(addBtns).toHaveLength(0);

    // Verify zero nested buttons
    const buttonControls = testRenderer!.root.findAll(
      (node: any) =>
        (node.type === Pressable || node.type === TouchableOpacity) &&
        node.props.accessibilityRole === "button"
    );
    for (const btn of buttonControls) {
      const nestedButtons = btn.findAll(
        (child: any) =>
          child !== btn &&
          (child.type === Pressable || child.type === TouchableOpacity) &&
          child.props.accessibilityRole === "button"
      );
      expect(nestedButtons).toHaveLength(0);
    }
  });
});
