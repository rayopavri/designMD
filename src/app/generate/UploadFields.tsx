"use client";

/** Screenshot-upload inputs for /generate, plus the small labelled value used in its summary. */
import { useRef, useState } from "react";
import { Loader2, Upload, X as XIcon } from "lucide-react";
import { BORDER, BORDER_SOFT, INK, MONO, MUTED, SUB, SURFACE, SURFACE_2 } from "@/lib/ui-data/tokens";
import { formatBytes } from "@/lib/image/compress";

export function UploadFields(props: {
  file: File | null;
  preview: string | null;
  onFile: (f: File | null) => void;
  preparing: boolean;
  originalBytes: number | null;
  brandName: string;
  onBrandName: (v: string) => void;
  status: "idle" | "running" | "done" | "failed";
  onSubmitButton: React.ReactNode;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const disabled = props.status === "running" || props.preparing;

  const accept = "image/png,image/jpeg,image/webp";

  // Show "12.4 MB → 0.8 MB" when we shrank the file, else just the size.
  const sizeLabel =
    props.file && props.originalBytes && props.originalBytes !== props.file.size
      ? `${formatBytes(props.originalBytes)} → ${formatBytes(props.file.size)}`
      : props.file
        ? formatBytes(props.file.size)
        : "";

  return (
    <div className="flex flex-col gap-3">
      <div
        onDragOver={(e) => {
          if (disabled) return;
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          if (disabled) return;
          e.preventDefault();
          setDragOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f) props.onFile(f);
        }}
        onClick={() => !disabled && inputRef.current?.click()}
        role="button"
        aria-label="Upload screenshot"
        tabIndex={disabled ? -1 : 0}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        className="rounded-xl border-2 border-dashed px-6 py-8 flex flex-col items-center justify-center gap-2 cursor-pointer transition-colors"
        style={{
          borderColor: dragOver ? INK : BORDER,
          background: dragOver ? SURFACE_2 : SURFACE,
          opacity: disabled ? 0.6 : 1,
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            // Clear the input so choosing the same file again (after Remove,
            // or after a rejected file) still fires a change.
            e.target.value = "";
            props.onFile(f);
          }}
          disabled={disabled}
        />
        {props.preparing ? (
          <div className="flex items-center gap-3 py-2" style={{ color: SUB }}>
            <Loader2 className="h-4 w-4 animate-spin" />
            <span className="text-[12.5px]">Optimizing screenshot…</span>
          </div>
        ) : props.file && props.preview ? (
          <div className="flex items-center gap-4 w-full">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={props.preview}
              alt={props.file.name}
              className="rounded-md border"
              style={{ borderColor: BORDER, maxHeight: 96, maxWidth: 160, objectFit: "cover" }}
            />
            <div className="flex-1 min-w-0">
              <div className="text-[12.5px] truncate" style={{ color: INK }}>
                {props.file.name}
              </div>
              <div className="text-[10.5px]" style={{ color: MUTED, fontFamily: MONO }}>
                {sizeLabel} · {props.file.type}
              </div>
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                props.onFile(null);
              }}
              className="h-7 w-7 rounded-full inline-flex items-center justify-center"
              style={{ background: SURFACE_2, color: SUB, border: `1px solid ${BORDER}` }}
              aria-label="Remove image"
              disabled={disabled}
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <>
            <span
              className="inline-flex h-9 w-9 rounded-full items-center justify-center"
              style={{ background: SURFACE_2, color: INK, border: `1px solid ${BORDER_SOFT}` }}
            >
              <Upload className="h-4 w-4" />
            </span>
            <div className="text-[13.5px]" style={{ color: INK }}>
              Drop a screenshot or click to browse
            </div>
            <div className="text-[11px]" style={{ color: MUTED, fontFamily: MONO }}>
              PNG, JPEG, WebP — big screenshots are auto-optimized
            </div>
          </>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-3 items-stretch">
        <input
          type="text"
          value={props.brandName}
          onChange={(e) => props.onBrandName(e.target.value)}
          placeholder="Brand name (e.g. Acme Design)"
          maxLength={120}
          className="flex-1 h-10 rounded-full border px-4 text-[13px] bg-transparent"
          style={{ color: INK, borderColor: BORDER, background: SURFACE }}
          disabled={disabled}
        />
        {props.onSubmitButton}
      </div>
    </div>
  );
}

export function Field({ label, value, accent }: { label: string; value: string; accent?: string }) {
  return (
    <div>
      <div className="text-[10.5px] uppercase tracking-[0.22em]" style={{ fontFamily: MONO, color: MUTED }}>
        {label}
      </div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="text-[14px]" style={{ color: INK, fontFamily: MONO }}>
          {value}
        </span>
        {accent ? <span className="h-1.5 w-1.5 rounded-full" style={{ background: accent }} /> : null}
      </div>
    </div>
  );
}
