import React from "react";
import type { Snapshot } from "./model";
export function CloudTwinBrand() {
  return (
    <span className="ct-brand">
      <img src="/favicon.svg" width="28" height="28" alt="" />
      ORBIQ <span>CloudTwin</span>
    </span>
  );
}
export function CloudMark({ provider }: { provider: Snapshot["provider"] }) {
  return (
    <svg
      aria-hidden="true"
      className="ct-cloudmark"
      viewBox="0 0 36 36"
      fill="none"
    >
      {provider === "azure" ? (
        <>
          <path d="M12 4h11L12 32H1Z" fill="#1277cf" />
          <path d="M20 4h5l10 28H24L12 22h10l-5-13Z" fill="#43aeec" />
        </>
      ) : provider === "gcp" ? (
        <g strokeWidth={6}>
          <path d="M7 18A11 11 0 0 1 26 10" stroke="#e64136" />
          <path d="M25 9q3 3 3 7a7 7 0 0 1-3 13h-7" stroke="#4285f4" />
          <path d="M18 29h-7q-4 0-6-3" stroke="#34a853" />
          <path d="M5 26a7 7 0 0 1 8-11" stroke="#ffb700" />
        </g>
      ) : (
        <>
          <text x="1" y="21" fontSize="19" fontWeight="600" fill="currentColor">
            aws
          </text>
          <path d="M3 24Q18 33 33 23" stroke="#ed9916" strokeWidth="2.7" />
        </>
      )}
    </svg>
  );
}
