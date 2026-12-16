import { PageHeader } from "../components/PageHeader";

/** 아직 만들지 않은 화면. 단계마다 하나씩 실제 화면으로 바뀐다. */
export function Placeholder({ title }: { title: string }) {
  return (
    <>
      <PageHeader title={title} />
      <div className="rounded-panel border border-dashed border-line bg-paper/60 px-6 py-14 text-center text-ink-soft">
        이 화면은 아직 만들고 있어요.
      </div>
    </>
  );
}
