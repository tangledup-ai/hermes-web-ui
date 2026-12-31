// User-controlled labels only select numeric parameters, never SVG markup.
export function quantAvatar(seed: string): string {
  let value = 0
  for (const char of seed) value = (Math.imul(value, 31) + char.codePointAt(0)!) >>> 0
  const hue = value % 360
  const tilt = ((value >>> 9) % 72) - 36
  const moon = 3 + ((value >>> 16) % 4)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="32" fill="hsl(${hue},58%,28%)"/>
    <g transform="rotate(${tilt} 32 32)">
      <circle cx="32" cy="32" r="18" fill="hsl(${hue + 35},92%,75%)"/>
      <path d="M15 28C3 29 1 39 32 39S61 29 49 28" fill="none" stroke="#fff" stroke-width="3"/>
      <circle cx="46" cy="12" r="${moon}" fill="#ffdb84"/>
      <path d="M16 9Q16 16 22 16Q16 16 16 23Q16 16 10 16Q16 16 16 9" fill="#fff"/>
    </g>
  </svg>`
  return 'data:image/svg+xml;base64,' + btoa(svg)
}
