import { RunView } from "@/components/run-view";

export default async function RunPage(props: PageProps<"/runs/[id]">) {
  const { id } = await props.params;
  return <RunView id={id} />;
}
