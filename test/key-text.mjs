// Read the renderer's flat <text> elements in order, keeping XML entities escaped.
export function keyText(svg) {
  const runs = svg.matchAll(/<text\b[^>]*>([^<]*)<\/text>/g);
  return Array.from(runs, match => match[1]).join("").replace(/\s/g, "");
}
