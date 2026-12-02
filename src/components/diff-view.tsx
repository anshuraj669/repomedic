export function DiffView({ diff }: { diff: string }) {
  const files = diff.split(/^diff --git /m).filter(Boolean);
  return (
    <section className="space-y-2" aria-label="Code changes">
      <h4 className="font-medium">Diff ({files.length} file{files.length === 1 ? "" : "s"})</h4>
      {files.map((f, i) => {
        const lines = f.split("\n");
        const name = lines[0].replace(/^a\/(\S+) b\/.*$/, "$1");
        const body = lines.slice(1).filter((l) => !/^(index |--- |\+\+\+ |new file mode|deleted file mode)/.test(l));
        return (
          <details key={i} open={i < 3} className="overflow-hidden rounded-lg border border-zinc-800">
            <summary className="cursor-pointer bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-300">{name}</summary>
            <pre className="max-h-96 overflow-auto bg-zinc-950/60 text-xs leading-5">
              {body.map((l, j) => (
                <div
                  key={j}
                  className={`px-3 ${l.startsWith("+") ? "diff-add" : l.startsWith("-") ? "diff-del" : l.startsWith("@@") ? "diff-hunk" : "text-zinc-400"}`}
                >
                  {l || " "}
                </div>
              ))}
            </pre>
          </details>
        );
      })}
    </section>
  );
}
