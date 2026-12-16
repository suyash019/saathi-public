// Records: the parent's (or caregiver's) view of the child's documents.
import Records from "../components/parent/Records";
import { useActivePatient, useCareMode } from "../lib/session";

export default function DocumentsPage() {
  const mode = useCareMode();
  const patient = useActivePatient();
  return <Records key={patient.id} caregiver={mode === "family"} />;
}
