import JSZip from "jszip";
import { buildBundleFiles, type BundleFileArgs } from "./bundleFiles";

export async function downloadBundleZip(args: BundleFileArgs) {
  const zip = new JSZip();
  for (const [path, contents] of Object.entries(buildBundleFiles(args))) {
    zip.file(path, contents);
  }

  const blob = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${args.slug}-design-system.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
