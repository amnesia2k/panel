import { useMemo } from "react";
import { encode } from "uqr";
import { qrPath } from "../security-format";

/** Quiet zone around the code, in modules (the QR spec asks for 4). */
const QUIET_ZONE = 4;

/**
 * A QR code drawn as one SVG path, black on white whatever the theme:
 * phone cameras read dark-on-light codes most reliably.
 */
export function QrCode({ value, label }: { value: string; label: string }) {
  const { path, size } = useMemo(() => {
    const qr = encode(value, { ecc: "M", border: 0 });
    return { path: qrPath(qr.data), size: qr.size };
  }, [value]);
  const full = size + QUIET_ZONE * 2;
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`${-QUIET_ZONE} ${-QUIET_ZONE} ${full} ${full}`}
      className="h-48 w-48 rounded-md bg-white"
      shapeRendering="crispEdges"
    >
      <path d={path} fill="#000" />
    </svg>
  );
}
