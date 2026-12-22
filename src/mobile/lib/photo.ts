// A photo taken on the phone, made light enough to send over a weak network before the engine
// stores it. Redrawing it also drops what the camera wrote inside the file (position, device).

const MAX_SIDE = 1920;
const QUALITY = 0.8;

export interface Photo {
  fileName: string;
  mimeType: "image/jpeg";
  blob: Blob;
  /** What the engine stores. */
  bytes: number[];
}

/** `photo-20261222-143005.jpg`, in the phone's own time. */
export function photoName(now: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`;
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  return `photo-${day}-${time}.jpg`;
}

export async function preparePhoto(file: File, now = new Date()): Promise<Photo> {
  const image = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("photo: no drawing surface");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", QUALITY),
    );
    if (!blob) throw new Error("photo: not encoded");
    const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
    return { fileName: photoName(now), mimeType: "image/jpeg", blob, bytes };
  } finally {
    image.close();
  }
}
