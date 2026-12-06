import { enrolAdminFactor } from "./admin-mfa";
import { adminUser } from "./workspaces";

export default async function globalSetup() {
  await enrolAdminFactor(adminUser());
}
