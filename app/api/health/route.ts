export async function GET() {
  return Response.json({ name: "QuickBox", status: "prototype", timestamp: new Date().toISOString() });
}
