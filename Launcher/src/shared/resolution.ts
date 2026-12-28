export function validResolution(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{2,3}x[1-9]\d{2,3}$/.test(value)) return false;
  const [width, height] = value.split('x').map(Number);
  return width >= 640 && width <= 7680 && height >= 480 && height <= 4320;
}
