import { AuthForm } from "@/components/auth-form";
import { FileField } from "@/components/file-field";
import { IMAGE_TYPES, type FileState } from "@/lib/files";
import { formatTime } from "@/lib/format-time";
import type { FormAnswer } from "@/lib/form-answer";
import { fileDownload } from "@/lib/workspaces";
import { deleteFile, uploadFile } from "../../../actions";

// What the owner's page and the client's review page share.

export type FileRow = {
  id: string;
  name: string;
  kind: "deliverable" | "upload" | "preview" | "small";
  content_type: string;
  preview_of: string | null;
  size_bytes: number;
  state: FileState;
  created_at: string;
  // Null once the uploader deleted their account (ADR 0052).
  uploaded_by: string | null;
  // Set when the file can't be downloaded: what it shows instead.
  status: string | null;
};

export type Decision = {
  file_id: string;
  // Null once the client deleted their account (ADR 0052).
  client_id: string | null;
  decision: "approved" | "changes_requested";
  comment: string | null;
};

export const DECISION_LABEL = { approved: "Approved", changes_requested: "Changes requested" } as const;

// What a listed file is, how big, when and by whom, with its download. A null uploader (a former
// member) has no name to show.
export function Meta({ file, uploader }: { file: FileRow; uploader: string }) {
  return (
    <>
      {formatSize(file.size_bytes)} ·{" "}
      {file.kind === "deliverable" ? "deliverable" : file.uploaded_by === null ? "from a former member" : "from a client"} · uploaded{" "}
      <time dateTime={file.created_at}>{formatTime(file.created_at)}</time> {file.uploaded_by === null ? null : <>by {uploader} </>}
      {file.status === null ? (
        <>
          · <a href={fileDownload(file.id)}>Download</a>
        </>
      ) : (
        <>· {file.status}</>
      )}
    </>
  );
}

type Place = { wid: string; pid: string };

export function DeleteForm({ wid, pid, file, answer }: Place & { file: FileRow; answer: FormAnswer }) {
  return (
    <AuthForm
      action={deleteFile}
      initialState={answer}
      submitLabel="Delete"
      confirm={`Delete ${file.name}${file.kind === "deliverable" ? " and the decisions on it" : ""}? This can't be undone.`}
    >
      <input type="hidden" name="workspace_id" value={wid} />
      <input type="hidden" name="project_id" value={pid} />
      <input type="hidden" name="file_id" value={file.id} />
    </AuthForm>
  );
}

export function UploadForm({ wid, pid, owner, answer }: Place & { owner: boolean; answer: FormAnswer }) {
  return (
    <>
      <h3>Add a file</h3>
      <p>
        Files up to 4 MB: PDF, Office or OpenDocument, text, CSV, PNG, JPEG, WebP, GIF, MP3, MP4 or ZIP.
        A workspace holds up to 200 MB, and each person can upload 30 files an hour. Everyone in this
        workspace can download them.
      </p>
      <AuthForm action={uploadFile} initialState={answer} submitLabel="Upload file" primary={owner}>
        <input type="hidden" name="workspace_id" value={wid} />
        <input type="hidden" name="project_id" value={pid} />
        <FileField withSmallCopy={owner} />
      </AuthForm>
    </>
  );
}

// The file itself when it is an image, else its preview picture, else its cover (ADR 0074). Every
// address is the download route's, which decides again who may read it.
export function Picture({ file, preview }: { file: FileRow; preview: FileRow | undefined }) {
  const shown = IMAGE_TYPES.includes(file.content_type) ? file : preview;
  if (shown?.state === "stored") {
    return (
      <div className="picture">
        {/* next/image would fetch through the optimizer, without the member's session. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={fileDownload(shown.id)} alt={`Picture of ${file.name}`} loading="lazy" />
      </div>
    );
  }
  return (
    <figure className="picture cover" aria-label={`Cover of ${file.name}`}>
      <span className="cover-name">{file.name}</span>
      <span>
        {TYPE_NAMES[file.content_type] ?? "File"} · {formatSize(file.size_bytes)}
      </span>
    </figure>
  );
}

const TYPE_NAMES: Record<string, string> = {
  "application/pdf": "PDF",
  "text/plain": "Text",
  "text/csv": "CSV",
  "application/msword": "Word",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "application/vnd.ms-excel": "Excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "application/vnd.ms-powerpoint": "PowerPoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
  "application/vnd.oasis.opendocument.text": "OpenDocument text",
  "application/vnd.oasis.opendocument.spreadsheet": "OpenDocument spreadsheet",
  "application/vnd.oasis.opendocument.presentation": "OpenDocument presentation",
  "application/zip": "ZIP",
  "audio/mpeg": "MP3",
  "video/mp4": "MP4",
  "image/png": "Image",
  "image/jpeg": "Image",
  "image/webp": "Image",
  "image/gif": "Image",
};

// The viewer's own decision when `uid` is given, and every client's current decision with the
// comment, as a list.
export function Decisions({ rows, uid, names }: { rows: Decision[]; uid?: string; names: Map<string, string> }) {
  const mine = uid === undefined ? undefined : rows.find((d) => d.client_id === uid);
  return (
    <>
      {mine ? <p>Your decision: {DECISION_LABEL[mine.decision]}</p> : null}
      {rows.length > 0 ? (
        <ul aria-label="Decisions">
          {rows.map((d, i) => (
            // Decisions of former members have no client id, so the key can't be it alone.
            <li key={d.client_id ?? `former-${i}`}>
              {d.client_id === null ? "a former member" : names.get(d.client_id) || "A client"}: {DECISION_LABEL[d.decision]}
              {d.comment ? <> “{d.comment}”</> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
