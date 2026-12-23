import { Tag } from "primereact/tag";
import type { AssistantLifecycle } from "../../shared/types";

const labels: Record<AssistantLifecycle, string> = {
  stopped: "Остановлен",
  starting: "Загрузка модели",
  running: "Работает",
  stopping: "Остановка",
  error: "Ошибка",
};

const severities: Record<AssistantLifecycle, "success" | "info" | "warning" | "danger" | "secondary"> = {
  stopped: "secondary",
  starting: "info",
  running: "success",
  stopping: "warning",
  error: "danger",
};

export default function StatusTag({ state }: { state: AssistantLifecycle }) {
  return <Tag severity={severities[state]} value={labels[state]} rounded aria-label={`Состояние: ${labels[state]}`} />;
}
