"use client";

// Old copy links (/copy/:id) now live on the design skill's own page, which
// has the install steps inline. Redirect there, or to the library for an id
// that no longer exists.
import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { SUB } from "@/lib/ui-data/tokens";
import { getItem } from "@/lib/ui-data/items";

function CopyRedirect() {
  const params = useParams<Record<string, string>>();
  const router = useRouter();
  const paramId = params?.id ?? "";
  const item = paramId ? getItem(paramId) : undefined;

  useEffect(() => {
    if (item) {
      const suffix = item.type === "bundle" ? "?install=1" : "";
      router.replace(`/library/${item.id}${suffix}`);
    } else {
      router.replace("/library");
    }
  }, [item, router]);

  return (
    <div className="mx-auto max-w-3xl px-6 lg:px-8 py-32 text-center">
      <p className="text-[13px]" style={{ color: SUB }}>
        Redirecting…
      </p>
    </div>
  );
}

export default CopyRedirect;
