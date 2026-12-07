import type { TestResult } from "../lib/api";
import { Notice } from "./ui";

export default function TestResultNote({ result }: { result: TestResult }) {
  return (
    <Notice tone={result.ok ? "ok" : "error"}>
      <p>{result.message}</p>
      {result.ok && result.buckets.length > 0 && (
        <p className="mt-1 truncate font-mono opacity-80">{result.buckets.join(", ")}</p>
      )}
    </Notice>
  );
}
