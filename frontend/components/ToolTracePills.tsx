"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Wrench,
} from "lucide-react";
import type { ToolTraceItem } from "@/lib/types";

interface ToolTracePillsProps {
  trace: ToolTraceItem[];
}

function formatArgsSummary(args: Record<string, unknown>): string {
  const entries = Object.entries(args).filter(
    ([, v]) => v !== undefined && v !== null && v !== ""
  );
  if (entries.length === 0) return "";
  return entries
    .slice(0, 3)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(", ");
}

export function ToolTracePills({ trace }: ToolTracePillsProps) {
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  if (trace.length === 0) return null;

  return (
    <div className="mb-2 space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {trace.map((item, idx) => {
          const isOpen = expandedIndex === idx;
          const summary = formatArgsSummary(item.arguments);
          return (
            <button
              key={`${item.tool}-${idx}`}
              type="button"
              onClick={() => setExpandedIndex(isOpen ? null : idx)}
              className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                item.is_error
                  ? "border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                  : "border-slate-200 bg-slate-50 text-slate-700 hover:border-orange-300 hover:bg-orange-50/60"
              }`}
              title="Click to inspect tool arguments and result"
            >
              {item.is_error ? (
                <AlertTriangle className="h-3 w-3 shrink-0 text-red-600" />
              ) : (
                <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-600" />
              )}
              <Wrench className="h-2.5 w-2.5 shrink-0 text-slate-400" />
              <span className="font-mono font-semibold">{item.tool}</span>
              {summary && (
                <span className="max-w-[180px] truncate text-slate-500">
                  ({summary})
                </span>
              )}
              {isOpen ? (
                <ChevronDown className="h-3 w-3 shrink-0 text-slate-400" />
              ) : (
                <ChevronRight className="h-3 w-3 shrink-0 text-slate-400" />
              )}
            </button>
          );
        })}
      </div>

      {expandedIndex !== null && trace[expandedIndex] && (
        <div className="rounded-xl border border-slate-200 bg-slate-900 p-3 text-[11px] text-slate-100 shadow-xs">
          <div className="mb-1.5 flex items-center justify-between text-slate-400">
            <span className="font-mono font-semibold text-orange-400">
              {trace[expandedIndex].tool}
            </span>
            <span>
              {trace[expandedIndex].is_error ? "Guardrail / Tool Error" : "Success"}
            </span>
          </div>
          <div className="space-y-2">
            <div>
              <div className="mb-0.5 text-[10px] uppercase tracking-wider text-slate-400">
                Arguments
              </div>
              <pre className="max-h-28 overflow-auto rounded-lg bg-slate-950/70 p-2 font-mono text-[11px] text-slate-200">
                {JSON.stringify(trace[expandedIndex].arguments, null, 2)}
              </pre>
            </div>
            <div>
              <div className="mb-0.5 text-[10px] uppercase tracking-wider text-slate-400">
                Result
              </div>
              <pre className="max-h-48 overflow-auto rounded-lg bg-slate-950/70 p-2 font-mono text-[11px] text-slate-200">
                {JSON.stringify(trace[expandedIndex].result, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
