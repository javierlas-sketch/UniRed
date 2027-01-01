export function UniRedLogo({
  size = 34,
  className = "",
}: {
  size?: number;
  className?: string;
}) {
  const width = Math.round(size * 1.2);
  return (
    <svg
      width={width}
      height={size}
      viewBox="0 0 48 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={`shrink-0 ${className}`}
      aria-hidden="true"
    >
      {/* Página izquierda y lomo exterior izquierdo */}
      <path
        d="M4 11.8L8.5 13M4 11.8V28.8C11.5 29.3 18 31.8 24 35.8"
        className="stroke-[#1B326B] dark:stroke-[#EEF2F7]"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8.5 28.5V6.5C15 7.5 20.5 10.8 24 15.8"
        className="stroke-[#1B326B] dark:stroke-[#EEF2F7]"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Arco superior derecho y segmento central del lomo */}
      <path
        d="M24 21.2V15.8C27.5 10.8 33 7.5 39.5 6.5V9.2"
        className="stroke-[#1B326B] dark:stroke-[#3B6FD4]"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Trazo ascendente de acierto + base derecha en verde esmeralda */}
      <path
        d="M14.2 19.6C18.2 21.4 21.6 24.2 24 27.8C28.4 19.8 35.4 13.4 44.2 10.2"
        stroke="var(--accent-teal)"
        strokeWidth="2.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M24 27.8V35.8C30 31.8 36.5 29.3 44 28.8V16"
        stroke="var(--accent-teal)"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M39.5 17.5V28.4"
        stroke="var(--accent-teal)"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function UniRedWordmark({ className = "" }: { className?: string }) {
  return (
    <span
      className={`font-display font-semibold tracking-tight whitespace-nowrap ${className}`}
    >
      <span className="text-[#1B326B] dark:text-[#EEF2F7]">Red</span>
      <span className="text-[#0F766E] dark:text-[#EEF2F7]">Uni</span>
    </span>
  );
}
