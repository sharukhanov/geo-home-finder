// The illustration is decorative. All labels and actions live in the form.
function Tree({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M0 0v-38m0 22-10-10m10 3 8-7M-2-9c-18 1-24-14-15-23-4-10 4-16 7-17 1-16 23-19 24 0 7 3 9 10 6 16 11 12 1 25-16 24" />
    </g>
  );
}
function Tower({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M-44 0v-46h12v-18h11v-24h8v-23h8l5-25 5 25h8v23h8v24h11v18h12V0M0-136v-13M-4-144l8-5-4 9-4-9 8 5zM-17-85h34M-10-108h20M-30-60h60" />
      {[-25, -15, -8, 0, 8, 15, 25].map((a) => (
        <path
          key={a}
          d={`M${a} -14V${Math.abs(a) > 18 ? -54 : Math.abs(a) > 10 ? -78 : -103}`}
          strokeDasharray="5 5"
        />
      ))}
    </g>
  );
}
export function Skyline() {
  return (
    <svg
      className="sky"
      viewBox="0 0 480 185"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <defs>
        <radialGradient id="glow">
          <stop stopColor="#0d9385" stopOpacity=".17" />
          <stop offset="1" stopColor="#14cbb4" stopOpacity="0" />
        </radialGradient>
        <pattern id="windows" width="9" height="9" patternUnits="userSpaceOnUse">
          <path stroke="#35617b" strokeWidth="2" d="M3 2v3" />
        </pattern>
      </defs>
      <ellipse cx="240" cy="105" rx="220" ry="92" fill="url(#glow)" />
      <g stroke="#4581a6" strokeWidth="1.25">
        <Tower x={85} y={142} s={0.88} />
        <Tower x={393} y={144} s={0.73} />
        <path
          fill="url(#windows)"
          d="M2 142v-38h26v-6h10v45m70-4V87h24v10h25v42M310 140V85h13V70h21v70M435 144V91h22v18h20v35"
        />
        <path d="M152 49h32m-22-5h32m102-7h27m-20-5h12M16 66h23m-17-5h9" />
      </g>
      <g stroke="#41f7bc" strokeWidth="1.85" fill="#091925">
        <path d="M7 147h463M169 144V92l61-45 54 46v51zM273 80h37l23 24h-48m-1 0h44v40h-44M251 60V40h15v30M159 95l71-54 66 54-6 7-60-50-66 50zM247 144v-31h17v31M257 131h2" />
        {[190, 218, 292].map((x, i) => (
          <g key={x} transform={`translate(${x} ${i === 1 ? 73 : 111})`} stroke="#ffcb71" strokeWidth="1.55">
            <path fill="#fcb865" fillOpacity=".85" d="M0 0h20v17H0z" />
            <path stroke="#1b3741" d="M10 0v17M0 8h20" />
          </g>
        ))}
        <Tree x={142} y={147} s={1.44} />
        <Tree x={351} y={147} s={1.21} />
        <Tree x={70} y={147} s={0.82} />
        <Tree x={424} y={147} s={0.83} />
        <path d="M15 147q0-22 17-14 8-17 18 2 11-2 12 12M86 147q8-30 20-12 15-6 18 12M168 147q-1-18 13-14 7-15 17 2 10-4 15 12M273 147q-2-17 15-13 12-24 23 0 19-4 19 13M368 147q0-29 17-15 8-18 16 3 13-2 13 12M444 147q5-22 14-9 8-10 16 9" />
        <path
          d="M247 146c-1 13-55 11-58 30m76-30c3 15-33 11-40 30m-110-17h50m-15 5h24m111-7h72m-45 6h20m-292-10h33m336 2h30"
          fill="none"
          strokeWidth="1.2"
        />
      </g>
    </svg>
  );
}
