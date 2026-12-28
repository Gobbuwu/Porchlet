"use client";

import { ErrorPage } from "@/components/error-page";

export default function AppError(props: { error: unknown; retry: () => void }) {
  return <ErrorPage {...props} />;
}
