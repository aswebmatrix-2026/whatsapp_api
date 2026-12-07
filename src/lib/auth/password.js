import bcrypt from "bcryptjs";

const COST = 12;
// Valid hash of a random string. Compared when the email is unknown so response time does not reveal which emails exist.
const DUMMY_HASH = "$2b$12$C6UzMDM.H6dfI/f/IKcEeO5Y0cE9n5Zr7nVx3pZk1v9m7n5S1sX6e";

export const hashPassword = (plain) => bcrypt.hash(plain, COST);
export const verifyPassword = (plain, hash) => bcrypt.compare(plain, hash || DUMMY_HASH).then((ok) => Boolean(hash) && ok);

/** Returns a list of problems, empty when the password is acceptable. */
export function passwordProblems(password, { email = "", name = "" } = {}) {
  const problems = [];
  if (typeof password !== "string") return ["Password is required"];
  if (password.length < 10) problems.push("Use at least 10 characters");
  if (password.length > 72) problems.push("Use at most 72 characters"); // bcrypt ignores bytes after 72
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password)) problems.push("Include upper and lower case letters");
  if (!/\d/.test(password)) problems.push("Include at least one number");
  const local = String(email).split("@")[0].toLowerCase();
  if (local.length >= 4 && password.toLowerCase().includes(local)) problems.push("Do not include your email name");
  if (name.length >= 4 && password.toLowerCase().includes(name.toLowerCase())) problems.push("Do not include your name");
  return problems;
}
