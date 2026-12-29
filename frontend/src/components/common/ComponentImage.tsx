import React, { useEffect, useState } from "react";

interface ComponentImageProps {
  src?: string | null;
  name: string;
  className?: string;
  imgClassName?: string;
  textClassName?: string;
  width?: number;
  height?: number;
}

function isUsableImageUrl(raw?: string | null): boolean {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/api/storage/files/") || trimmed.startsWith("data:image/")) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export const ComponentImage: React.FC<ComponentImageProps> = ({
  src,
  name,
  className = "w-full h-full rounded-xl bg-[#F8FAFC] border border-[#E5E7EB]",
  imgClassName = "w-full h-full object-contain",
  textClassName = "text-xs font-semibold text-[#334155]",
  width = 96,
  height = 96,
}) => {
  const trimmedSrc = String(src || "").trim();
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [trimmedSrc]);

  const canRenderImg = isUsableImageUrl(trimmedSrc) && !hasError;

  return (
    <div
      className={`overflow-hidden flex items-center justify-center ${className}`}
      title={name}
    >
      {canRenderImg ? (
        <img
          src={trimmedSrc}
          alt={name}
          width={width}
          height={height}
          className={imgClassName}
          loading="lazy"
          onError={() => setHasError(true)}
        />
      ) : (
        <span
          className={`w-full h-full flex items-center justify-center text-center p-2 leading-snug break-words overflow-hidden ${textClassName}`}
        >
          {name || "Component"}
        </span>
      )}
    </div>
  );
};
