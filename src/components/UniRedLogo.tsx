export function UniRedLogo({ size = 36 }: { size?: number }) {
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-xl text-white"
      style={{
        width: size,
        height: size,
        background: "linear-gradient(135deg, #6366F1 0%, #38BDF8 100%)",
      }}
      aria-hidden="true"
    >
      <svg
        width={Math.round(size * 0.56)}
        height={Math.round(size * 0.56)}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="2.5" y="3" width="6" height="6" rx="1.2" />
        <rect x="15.5" y="3" width="6" height="6" rx="1.2" />
        <rect x="9" y="15" width="6" height="6" rx="1.2" />
        <path d="M5.5 9v3h13V9" />
        <path d="M12 12v3" />
      </svg>
    </div>
  );
}
