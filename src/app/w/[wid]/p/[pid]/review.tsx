import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { LogOut } from "@/components/log-out";
import { DimsLamp } from "@/components/moves/form-status";
import { PageAnswer } from "@/components/page-answer";
import { type FormAnswer, pageAnswers } from "@/lib/form-answer";
import { projectPage, workspacePage } from "@/lib/workspaces";
import { setApproval } from "../../../actions";
import { projectForms as forms } from "./forms";
import { DECISION_LABEL, type Decision, Decisions, DeleteForm, type FileRow, Meta, Picture, UploadForm } from "./parts";
import "./review.css";

type Props = {
  wid: string;
  pid: string;
  uid: string;
  workspaceName: string;
  projectName: string;
  active: boolean;
  /** The project's files without their pictures, oldest first. */
  files: FileRow[];
  previews: Map<string | null, FileRow>;
  byFile: Map<string, Decision[]>;
  names: Map<string, string>;
  uploader: (file: FileRow) => string;
  canDelete: Set<string>;
  query: Record<string, string | string[] | undefined>;
};

// The client's review page (spec #299 D1, D9 to D11): one waiting file under the lamp, the others a
// link away, then what was answered and what the client sent. set_approval decides every answer
// again, so which forms show is only a hint.
export function Review(props: Props) {
  const { wid, pid, uid, active, files, previews, byFile, names, uploader, canDelete, query } = props;
  const mine = (f: FileRow) => byFile.get(f.id)?.find((d) => d.client_id === uid);
  const deliverables = files.filter((f) => f.kind === "deliverable" && f.state === "stored");
  const waiting = active ? deliverables.filter((f) => !mine(f)) : [];
  const answered = deliverables.filter((f) => mine(f));
  // A native post's answer names its form but not ?file=, so it brings that file back.
  const current =
    waiting.find((f) => f.id === query.file) ?? waiting.find((f) => forms.approval(f.id) === query.form) ?? waiting[0];
  const others = waiting.filter((f) => f !== current);
  const rest = files.filter((f) => f !== current && !waiting.includes(f) && !answered.includes(f));
  const sent = rest.filter((f) => f.kind === "upload" && f.uploaded_by === uid);
  const other = rest.filter((f) => !sent.includes(f));

  const answers = pageAnswers(query, [
    ...(active ? [forms.upload] : []),
    ...files.filter((f) => canDelete.has(f.id) && !others.includes(f)).map((f) => forms.file(f.id)),
    ...(current ? [current] : []).concat(active ? answered : []).map((f) => forms.approval(f.id)),
  ]);

  const approval = (f: FileRow, answer: FormAnswer, primary: boolean) => (
    <AuthForm
      action={setApproval}
      initialState={answer}
      submitLabel="Approve"
      primary={primary}
      choices={[
        { label: "Approve", name: "decision", value: "approved" },
        { label: "Request changes", name: "decision", value: "changes_requested" },
      ]}
      opens={{
        choice: "changes_requested",
        field: (
          <label>
            Comment (optional)
            <textarea name="comment" rows={2} />
          </label>
        ),
      }}
    >
      <input type="hidden" name="workspace_id" value={wid} />
      <input type="hidden" name="project_id" value={pid} />
      <input type="hidden" name="file_id" value={f.id} />
      <DimsLamp />
    </AuthForm>
  );
  const remove = (f: FileRow) =>
    canDelete.has(f.id) ? <DeleteForm wid={wid} pid={pid} file={f} answer={answers.form(forms.file(f.id))} /> : null;
  const item = (f: FileRow) => {
    const decision = mine(f);
    const answer = answers.form(forms.approval(f.id));
    return (
      <li key={f.id} aria-label={f.name}>
        <h3>{f.name}</h3>
        <p>
          <Meta file={f} uploader={uploader(f)} />
        </p>
        {f.kind === "deliverable" ? <Picture file={f} preview={previews.get(f.id)} /> : null}
        {decision ? <p>Your decision: {DECISION_LABEL[decision.decision]}</p> : null}
        {f.kind === "deliverable" ? <Decisions rows={byFile.get(f.id) ?? []} names={names} /> : null}
        {decision && active ? (
          // Closes again once a new answer is stored.
          <details key={`${decision.decision} ${decision.comment}`} open={answer.error !== undefined}>
            <summary>Change your answer</summary>
            {approval(f, answer, false)}
          </details>
        ) : null}
        {remove(f)}
      </li>
    );
  };

  return (
    <main className="review">
      <section aria-label="Review" className="stage" data-lamp={current ? "on" : "off"}>
        <div className="above">
          <header>
            <p className="mark">
              <Link href={workspacePage(wid)}>{props.workspaceName}</Link>
            </p>
            <h1>{props.projectName}</h1>
          </header>
          <div className="messages">
            {active ? null : <p>This project is archived: its files stay available, and no files can be added.</p>}
            <PageAnswer answer={answers.top} />
          </div>
        </div>
        <div className="scene">
          <div className="wall" aria-hidden="true" />
          {current ? (
            <ul aria-label="Waiting files" className="lit">
              <li key={current.id} aria-label={current.name}>
                <div className="piece">
                  <Picture file={current} preview={previews.get(current.id)} />
                </div>
                <div className="caption">
                  <div>
                    <h2>{current.name}</h2>
                    <p>
                      <Meta file={current} uploader={uploader(current)} />
                    </p>
                    <Decisions rows={byFile.get(current.id) ?? []} names={names} />
                  </div>
                  <div className="answer">
                    {approval(current, answers.form(forms.approval(current.id)), true)}
                    {remove(current)}
                  </div>
                </div>
              </li>
            </ul>
          ) : (
            <div className="lit">
              <div className="piece" />
              <div className="caption">
                <div>
                  <h2>Nothing needs you</h2>
                  {active ? <p>The light comes back on when there is something new.</p> : null}
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {others.length > 0 ? (
        <nav aria-label="Also waiting" className="waiting">
          <span aria-hidden="true">Also waiting</span>
          {others.map((f) => (
            <Link key={f.id} href={`${projectPage(wid, pid)}?file=${f.id}`}>
              {f.name}
            </Link>
          ))}
        </nav>
      ) : null}

      <div className="rest">
        {answered.length > 0 ? (
          <section aria-labelledby="answered">
            <h2 id="answered">Already answered</h2>
            <ul aria-label="Answered files">{answered.map(item)}</ul>
          </section>
        ) : null}
        <section aria-labelledby="sent">
          <h2 id="sent">Files you sent</h2>
          {sent.length === 0 ? <p>Nothing sent yet.</p> : null}
          <ul aria-label="Files you sent">{sent.map(item)}</ul>
          {active ? <UploadForm wid={wid} pid={pid} owner={false} answer={answers.form(forms.upload)} /> : null}
        </section>
        {other.length > 0 ? (
          <section aria-labelledby="other">
            <h2 id="other">Other files</h2>
            <ul aria-label="Other files">{other.map(item)}</ul>
          </section>
        ) : null}
        <LogOut />
      </div>
    </main>
  );
}
