import React from "react";
import { ReturnRequestsPanel } from "../../components/common/ReturnRequestsPanel";
import { useAuth } from "../../contexts/AuthContext";

export const ReturnApprovals: React.FC = () => {
  const { user } = useAuth();
  const mode = user?.role === "admin" ? "admin" : "faculty";

  return (
    <ReturnRequestsPanel
      mode={mode}
      title="Return Approvals & Inspection Queue"
      subtitle="Review student return requests, verify physical component condition, and restore stock to cabinet inventory"
    />
  );
};
