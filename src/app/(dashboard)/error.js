"use client";

import { TriangleAlert } from "lucide-react";
import EmptyState from "@/components/common/EmptyState";
import Button from "@/components/common/Button";
import { Card, CardBody } from "@/components/common/Card";

export default function DashboardError({ error, reset }) {
  return (
    <Card>
      <CardBody>
        <EmptyState
          icon={TriangleAlert}
          title="This page could not load"
          description={error?.message || "An unexpected error occurred. Try loading the page again."}
          action={<Button onClick={reset}>Try again</Button>}
        />
      </CardBody>
    </Card>
  );
}
