"use client";

import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  MapPin,
  Package,
  RefreshCw,
  ShoppingBag,
  XCircle,
} from "lucide-react";
import { cancelOrder, placeOrder, previewOrder, trackOrder } from "@/lib/api";
import type { CartState, OrderPreview, OrderState } from "@/lib/types";

interface CartOrderSidebarProps {
  token: string | null;
  cart: CartState;
  pendingPreview: OrderPreview | null;
  activeOrder: OrderState | null;
  onCartUpdated: (cart: CartState) => void;
  onPreviewUpdated: (preview: OrderPreview | null) => void;
  onOrderUpdated: (order: OrderState | null) => void;
}

const ORDER_STEPS = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

const STEP_LABELS: Record<string, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "Out for Delivery",
  DELIVERED: "Delivered",
};

export function CartOrderSidebar({
  token,
  cart,
  pendingPreview,
  activeOrder,
  onCartUpdated,
  onPreviewUpdated,
  onOrderUpdated,
}: CartOrderSidebarProps) {
  const [actionLoading, setActionLoading] = useState(false);
  const [sidebarError, setSidebarError] = useState<string | null>(null);
  const [highValueAwaitingConfirm, setHighValueAwaitingConfirm] =
    useState<OrderPreview | null>(null);

  const activeHighValuePrompt =
    cart.items.length > 0 && cart.requires_high_value_reconfirm
      ? highValueAwaitingConfirm
      : null;

  // Poll active order every 5 seconds while not terminal
  useEffect(() => {
    if (!token || !activeOrder) return;
    if (
      activeOrder.status === "DELIVERED" ||
      activeOrder.status === "CANCELLED"
    ) {
      return;
    }

    const interval = setInterval(async () => {
      try {
        const latest = await trackOrder(token, activeOrder.id);
        onOrderUpdated(latest);
      } catch {
        // Keep current state if transient poll fails.
      }
    }, 5000);

    return () => clearInterval(interval);
  }, [token, activeOrder, onOrderUpdated]);

  const handleConfirmAndOrder = async () => {
    if (!token || cart.items.length === 0) return;
    setActionLoading(true);
    setSidebarError(null);
    try {
      const preview =
        pendingPreview && pendingPreview.total_amount === cart.total_amount
          ? pendingPreview
          : await previewOrder(token);
      onPreviewUpdated(preview);

      if (preview.requires_high_value_reconfirm) {
        setHighValueAwaitingConfirm(preview);
        return;
      }

      const placed = await placeOrder(token, preview.confirmation_id, false);
      onOrderUpdated(placed);
      onPreviewUpdated(null);
      onCartUpdated({
        restaurant_id: null,
        restaurant_name: null,
        items: [],
        total_amount: 0,
        eta_minutes: null,
        requires_high_value_reconfirm: false,
      });
    } catch (err) {
      setSidebarError(
        err instanceof Error ? err.message : "Could not place order."
      );
    } finally {
      setActionLoading(false);
    }
  };

  const handleHighValueConfirm = async () => {
    if (!token || !highValueAwaitingConfirm) return;
    setActionLoading(true);
    setSidebarError(null);
    try {
      const placed = await placeOrder(
        token,
        highValueAwaitingConfirm.confirmation_id,
        true
      );
      onOrderUpdated(placed);
      onPreviewUpdated(null);
      setHighValueAwaitingConfirm(null);
      onCartUpdated({
        restaurant_id: null,
        restaurant_name: null,
        items: [],
        total_amount: 0,
        eta_minutes: null,
        requires_high_value_reconfirm: false,
      });
    } catch (err) {
      setSidebarError(
        err instanceof Error ? err.message : "Could not confirm high-value order."
      );
    } finally {
      setActionLoading(false);
    }
  };

  const handleCancelOrder = async () => {
    if (!token || !activeOrder) return;
    setActionLoading(true);
    setSidebarError(null);
    try {
      const cancelled = await cancelOrder(token, activeOrder.id);
      onOrderUpdated(cancelled);
    } catch (err) {
      setSidebarError(
        err instanceof Error ? err.message : "Could not cancel order."
      );
    } finally {
      setActionLoading(false);
    }
  };

  const handleManualRefreshOrder = async () => {
    if (!token || !activeOrder) return;
    setActionLoading(true);
    setSidebarError(null);
    try {
      const latest = await trackOrder(token, activeOrder.id);
      onOrderUpdated(latest);
    } catch (err) {
      setSidebarError(
        err instanceof Error ? err.message : "Failed to refresh order status."
      );
    } finally {
      setActionLoading(false);
    }
  };

  const currentStepIndex = activeOrder
    ? ORDER_STEPS.indexOf(activeOrder.status as (typeof ORDER_STEPS)[number])
    : -1;
  const canCancel =
    activeOrder?.status === "PLACED" || activeOrder?.status === "ACCEPTED";

  return (
    <aside className="flex h-full flex-col gap-4">
      {sidebarError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
          {sidebarError}
        </div>
      )}

      {/* Live Cart Card */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-orange-50 text-orange-600">
              <ShoppingBag className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Live Cart</h2>
              <p className="text-xs text-slate-500">
                {cart.restaurant_name || "No restaurant selected"}
              </p>
            </div>
          </div>
          {cart.eta_minutes !== null && cart.items.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-700">
              <Clock className="h-3 w-3 text-orange-600" />
              {cart.eta_minutes} min
            </span>
          )}
        </div>

        {cart.items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-6 text-center text-xs text-slate-500">
            Your cart is empty. Ask Twiggy Genie to find safe dishes and add them!
          </div>
        ) : (
          <div className="space-y-3">
            <ul className="divide-y divide-slate-100">
              {cart.items.map((item) => (
                <li
                  key={item.dish_id}
                  className="flex items-start justify-between gap-2 py-2 text-xs"
                >
                  <div>
                    <div className="font-medium text-slate-900">
                      {item.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                      <span
                        className={`inline-block h-2 w-2 rounded-full ${
                          item.veg_type === "veg"
                            ? "bg-emerald-500"
                            : item.veg_type === "egg"
                            ? "bg-amber-500"
                            : "bg-rose-500"
                        }`}
                      />
                      <span>
                        {item.quantity} × ₹{item.price}
                      </span>
                      {item.jain_friendly && (
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                          Jain
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="font-semibold text-slate-900">
                    ₹{item.line_total}
                  </span>
                </li>
              ))}
            </ul>

            {cart.requires_high_value_reconfirm && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <div>
                  <span className="font-semibold">High-Value Order (&gt; ₹2,000)</span>
                  <p className="mt-0.5 text-[11px] text-amber-700">
                    Explicit re-confirmation is required before placing this order.
                  </p>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between border-t border-slate-100 pt-2.5 text-sm">
              <span className="font-medium text-slate-600">Total</span>
              <span className="text-base font-bold text-slate-900">
                ₹{cart.total_amount}
              </span>
            </div>

            {activeHighValuePrompt ? (
              <div className="space-y-2 rounded-xl border border-orange-200 bg-orange-50/70 p-3">
                <p className="text-xs font-medium text-slate-800">
                  Confirm high-value order of{" "}
                  <span className="font-bold">
                    ₹{activeHighValuePrompt.total_amount}
                  </span>{" "}
                  to {activeHighValuePrompt.delivery_address || "your address"}?
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={handleHighValueConfirm}
                    className="flex-1 rounded-xl bg-orange-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-orange-700 disabled:opacity-60"
                  >
                    {actionLoading ? "Placing..." : "Yes, Confirm Order"}
                  </button>
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => setHighValueAwaitingConfirm(null)}
                    className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Back
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={!token || actionLoading}
                onClick={handleConfirmAndOrder}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-orange-700 disabled:opacity-60"
              >
                <CheckCircle2 className="h-4 w-4" />
                {actionLoading ? "Processing..." : "Confirm & Order"}
              </button>
            )}
          </div>
        )}
      </section>

      {/* Live Order Tracker Card */}
      {activeOrder && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-slate-900 text-white">
                <Package className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Order Tracker
                </h2>
                <p className="font-mono text-[11px] text-slate-500">
                  {activeOrder.id}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleManualRefreshOrder}
              disabled={actionLoading}
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
              title="Refresh order status"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${actionLoading ? "animate-spin" : ""}`}
              />
            </button>
          </div>

          {activeOrder.status === "CANCELLED" ? (
            <div className="mb-3 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-semibold text-red-700">
              <XCircle className="h-4 w-4 shrink-0" />
              Order Cancelled
            </div>
          ) : (
            <div className="mb-3 space-y-2">
              {ORDER_STEPS.map((step, idx) => {
                const completed = currentStepIndex >= idx;
                const isCurrent = currentStepIndex === idx;
                return (
                  <div key={step} className="flex items-center gap-2.5">
                    <div
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                        completed
                          ? "bg-orange-600 text-white"
                          : "border border-slate-200 bg-slate-50 text-slate-400"
                      }`}
                    >
                      {completed ? "✓" : idx + 1}
                    </div>
                    <span
                      className={`text-xs ${
                        isCurrent
                          ? "font-semibold text-orange-700"
                          : completed
                          ? "font-medium text-slate-800"
                          : "text-slate-400"
                      }`}
                    >
                      {STEP_LABELS[step]}
                    </span>
                    {isCurrent && activeOrder.status !== "DELIVERED" && (
                      <span className="ml-auto rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-medium text-orange-600">
                        Live
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="space-y-1.5 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5 text-slate-400" />
                {activeOrder.delivery_address || "City Center"}
              </span>
              <span className="font-semibold text-slate-900">
                ₹{activeOrder.total_amount}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>ETA: ~{activeOrder.eta_minutes} min</span>
              <span>{activeOrder.items.length} item(s)</span>
            </div>
          </div>

          {activeOrder.status !== "CANCELLED" &&
            activeOrder.status !== "DELIVERED" && (
              <button
                type="button"
                disabled={!canCancel || actionLoading}
                onClick={handleCancelOrder}
                className="mt-3 w-full rounded-xl border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-600 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400"
              >
                {canCancel
                  ? "Cancel Order"
                  : `Cannot cancel (${STEP_LABELS[activeOrder.status] || activeOrder.status})`}
              </button>
            )}
        </section>
      )}
    </aside>
  );
}
