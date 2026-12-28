import { logOut } from "@/app/(auth)/actions";

// On every signed-in page (ASVS 5.0.0 7.4.4). A plain form, so it works without JavaScript.
export function LogOut() {
  return (
    <form action={logOut}>
      <button type="submit">Log out</button>
    </form>
  );
}
