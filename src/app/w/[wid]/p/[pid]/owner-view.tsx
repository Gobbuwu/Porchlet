import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { FileField } from "@/components/file-field";
import { LogOut } from "@/components/log-out";
import { PageAnswer } from "@/components/page-answer";
import { IMAGE_TYPES } from "@/lib/files";
import { type FormAnswer, pageAnswers } from "@/lib/form-answer";
import { workspacePage } from "@/lib/workspaces";
import { addPreview, removePreview } from "../../../actions";
import { projectForms as forms } from "./forms";
import { type Decision, DecisionLine, DeleteForm, type FileRow, Meta, Picture, UploadForm } from "./parts";
import "./owner.css";

type Props = {
  wid: string;
  pid: string;
  workspaceName: string;
  projectName: string;
  active: boolean;
  /** The project's files without their pictures, oldest first. */
  files: FileRow[];
  previews: Map<string | null, FileRow>;
  byFile: Map<string, Decision[]>;
  names: Map<string, string>;
  /** The ids of the workspace's clients, or null if they couldn't be read. */
  clients: string[] | null;
  uploader: (file: FileRow) => string;
  canDelete: Set<string>;
  query: Record<string, string | string[] | undefined>;
};

// The owner's project page (spec #299 US5, US6, D7, D12): no scene, each file a card with a small
// picture, and for a deliverable what every client said, or that it waits for them.
export function OwnerView(props: Props) {
  const { wid, pid, active, files, previews, byFile, names, clients, uploader, canDelete, query } = props;
  // A message for a file that is gone (just deleted) shows at the top (ADR 0025).
  const answers = pageAnswers(query, [
    ...(active ? [forms.upload] : []),
    ...files.filter((f) => canDelete.has(f.id)).map((f) => forms.file(f.id)),
    ...files.filter((f) => hasPreviewForm(f, previews.get(f.id), active)).map((f) => forms.preview(f.id)),
  ]);

  return (
    <main className="owner">
      <p>
        <Link href={workspacePage(wid)}>{props.workspaceName}</Link>
      </p>
      <h1>{props.projectName}</h1>
      {active ? null : <p>This project is archived: its files stay available, and no files can be added.</p>}
      <PageAnswer answer={answers.top} />
      {clients === null ? <p className="error">Who still has to answer couldn’t be loaded. Reload the page to try again.</p> : null}

      <section aria-labelledby="files">
        <h2 id="files">Files</h2>
        {files.length === 0 ? <p>No files yet.</p> : null}
        <ul aria-label="Files" className="cards">
          {files.map((f) => (
            <li key={f.id} aria-label={f.name}>
              {f.kind === "deliverable" ? <Picture file={f} preview={previews.get(f.id)} /> : null}
              <div className="about">
                <h3>{f.name}</h3>
                <p>
                  <Meta file={f} uploader={uploader(f)} />
                </p>
                {f.kind === "deliverable" ? (
                  <States
                    rows={byFile.get(f.id) ?? []}
                    names={names}
                    clients={clients ?? []}
                    // Only what set_approval would take can be waited for (spec #299 D9).
                    open={active && f.state === "stored"}
                  />
                ) : null}
                {hasPreviewForm(f, previews.get(f.id), active) ? (
                  <PreviewForm
                    wid={wid}
                    pid={pid}
                    file={f}
                    preview={previews.get(f.id)}
                    answer={answers.form(forms.preview(f.id))}
                  />
                ) : null}
                {canDelete.has(f.id) ? <DeleteForm wid={wid} pid={pid} file={f} answer={answers.form(forms.file(f.id))} /> : null}
              </div>
            </li>
          ))}
        </ul>
        {active ? <UploadForm wid={wid} pid={pid} owner answer={answers.form(forms.upload)} /> : null}
      </section>
      <LogOut />
    </main>
  );
}

// One line for each client, in the order they joined, then the answers of people who are no longer
// clients.
function States({
  rows,
  names,
  clients,
  open,
}: {
  rows: Decision[];
  names: Map<string, string>;
  clients: string[];
  open: boolean;
}) {
  const lines = [
    ...clients.map((id) => ({ id, decision: rows.find((d) => d.client_id === id) })),
    ...rows.filter((d) => d.client_id === null || !clients.includes(d.client_id)).map((d) => ({ id: d.client_id, decision: d })),
  ].filter((line) => line.decision !== undefined || open);
  return lines.length > 0 ? (
    <ul aria-label="Decisions" className="states">
      {lines.map(({ id, decision }, i) => (
        // Decisions of former members have no client id, so the key can't be it alone.
        <li key={id ?? `former-${i}`} data-state={decision?.decision ?? "waiting"}>
          {decision ? <DecisionLine decision={decision} names={names} /> : <>Waiting for {names.get(id!) || "a client"}</>}
        </li>
      ))}
    </ul>
  ) : null;
}

// A deliverable that can't show itself has one while there is a picture to remove, or room to add one.
function hasPreviewForm(file: FileRow, preview: FileRow | undefined, active: boolean): boolean {
  if (file.kind !== "deliverable" || IMAGE_TYPES.includes(file.content_type)) return false;
  return preview !== undefined || (active && file.state === "stored");
}

// An owner's preview picture for one file: add it, or remove the one there is (replacing is both).
function PreviewForm({
  wid,
  pid,
  file,
  preview,
  answer,
}: {
  wid: string;
  pid: string;
  file: FileRow;
  preview: FileRow | undefined;
  answer: FormAnswer;
}) {
  const hidden = (fileId: string) => (
    <>
      <input type="hidden" name="workspace_id" value={wid} />
      <input type="hidden" name="project_id" value={pid} />
      <input type="hidden" name="file_id" value={fileId} />
    </>
  );
  // Keyed, so one form's message doesn't carry over to the other.
  return preview ? (
    <>
      {preview.status === null ? null : <p>Preview picture: {preview.status}</p>}
      <AuthForm key="remove" action={removePreview} initialState={answer} submitLabel="Remove preview picture">
        {hidden(preview.id)}
        <input type="hidden" name="of_id" value={file.id} />
      </AuthForm>
    </>
  ) : (
    <AuthForm key="add" action={addPreview} initialState={answer} submitLabel="Add preview picture">
      {hidden(file.id)}
      <FileField label="Preview picture" accept={IMAGE_TYPES.join(",")} withSmallCopy />
    </AuthForm>
  );
}
