import Link from "next/link";
import type { ReactNode } from "react";
import { LogOut } from "@/components/log-out";
import { PageAnswer } from "@/components/page-answer";
import type { FormAnswer } from "@/lib/form-answer";
import { peoplePage, settingsPage, workspacePage } from "@/lib/workspaces";
import "./workspace.css";

type Props = {
  wid: string;
  name: string;
  owner: boolean;
  current: "projects" | "people" | "settings";
  answer: FormAnswer;
  children: ReactNode;
};

// What the three pages of a workspace share: the name, the menu between them and the top message.
export function WorkspaceShell({ wid, name, owner, current, answer, children }: Props) {
  const pages = [
    ["projects", "Projects", workspacePage(wid)],
    ["people", "People", peoplePage(wid)],
    ...(owner ? [["settings", "Settings", settingsPage(wid)]] : []),
  ];
  return (
    <main className="workspace">
      <p>
        <Link href="/w">All workspaces</Link>
      </p>
      <h1>{name}</h1>
      <p>You are {owner ? "an owner" : "a client"} of this workspace.</p>
      <nav aria-label="Workspace" className="menu">
        {pages.map(([key, label, href]) => (
          <Link key={key} href={href} className="button" aria-current={key === current ? "page" : undefined}>
            {label}
            {key === current ? <span className="tab-light" /> : null}
          </Link>
        ))}
      </nav>
      <PageAnswer answer={answer} />
      {children}
      <LogOut />
    </main>
  );
}
