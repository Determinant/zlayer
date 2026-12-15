type Point = readonly [number, number];
const RAD = Math.PI / 180;

export function compassDirection(point: Point, target: Point): string {
  const lat1 = point[1] * RAD, lat2 = target[1] * RAD, delta = (target[0] - point[0]) * RAD;
  const bearing = (Math.atan2(Math.sin(delta) * Math.cos(lat2),
    Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(delta)) / RAD + 360) % 360;
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(bearing / 45) % 8]!;
}
