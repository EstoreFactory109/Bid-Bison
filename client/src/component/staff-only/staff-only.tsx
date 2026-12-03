import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { isAdminSession } from "../../core/auth/adminSession";

/**
 * Pages still in testing (Profit, All Clients): shown only to Bid Bison staff inside an account
 * (an admin's "Login as user" or an account manager, the token's `imp` claim). Anyone else opening
 * the URL goes home; the backend refuses their API calls too (switchedAdminMiddleware).
 */
export default function StaffOnly({ children }: { children: ReactNode }) {
  if (!isAdminSession()) return <Navigate to="/" replace />;
  return <>{children}</>;
}
