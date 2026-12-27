import { redirect } from "next/navigation";
import { getUser } from "@/lib/auth";
import AdminDashboard from "@/components/AdminDashboard";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const u = await getUser();
  if (!u) redirect("/");
  if (u.role !== "ADMIN") redirect(u.role === "DRIVER" ? "/driver" : "/passenger");
  return <AdminDashboard adminName={u.name} />;
}
