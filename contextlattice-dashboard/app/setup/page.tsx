"use client";

import FirstHandoff from "@/components/FirstHandoff";
import { useDashboardAuthRequired } from "@/lib/useDashboardAuthMode";
import "./handoff.css";

export default function SetupPage() {
  const accountMode = useDashboardAuthRequired();
  return <FirstHandoff allowWriteKey requireWriteKey={accountMode !== true} />;
}
