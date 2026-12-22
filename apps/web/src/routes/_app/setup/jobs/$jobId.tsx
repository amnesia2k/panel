import { createFileRoute } from "@tanstack/react-router";
import { JobPage } from "@/features/setup/components/job-page";

export const Route = createFileRoute("/_app/setup/jobs/$jobId")({
  head: () => ({ meta: [{ title: "Job | Panel" }] }),
  component: JobRoute,
});

function JobRoute() {
  const { jobId } = Route.useParams();
  return <JobPage jobId={jobId} />;
}
