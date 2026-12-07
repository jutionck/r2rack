import { CircleAlert, CircleCheck } from "lucide-react";
import type { TestResult } from "../lib/api";

export default function TestResultNote({ result }: { result: TestResult }) {
  const Icon = result.ok ? CircleCheck : CircleAlert;
  return (
    <div
      className={`flex gap-2 rounded-md px-3 py-2 text-xs ${
        result.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"
      }`}
    >
      <Icon size={14} className="mt-px shrink-0" />
      <div className="min-w-0">
        <p className="whitespace-pre-line">{result.message}</p>
        {result.ok && result.buckets.length > 0 && (
          <p className="mt-1 truncate text-emerald-700/80">{result.buckets.join(", ")}</p>
        )}
      </div>
    </div>
  );
}
