// Página /restablecer/: fija la contraseña con el token del correo
// (bienvenida o recuperación) contra el Worker shinext-auth.
// Migración fuera de Firebase, fase 1, 2026-12-15.
import { resetPassword } from "../lib/auth-client";
import { errorMessage } from "../lib/format";

const form = document.querySelector<HTMLFormElement>("#reset-form");
const status = document.querySelector<HTMLElement>("#reset-status");
const button = document.querySelector<HTMLButtonElement>("#reset-button");
const links = document.querySelector<HTMLElement>("#reset-links");
const token = new URLSearchParams(window.location.search).get("token") ?? "";

function setStatus(message: string, kind = ""): void {
  if (!status) return;
  status.textContent = message;
  status.dataset.kind = kind;
}

if (!token) {
  setStatus(
    "Este enlace no trae el código de tu correo. Abre el enlace completo que te enviamos o pide uno nuevo desde el inicio de sesión.",
    "error",
  );
  if (button) button.disabled = true;
}

form?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const password = String(
    form.querySelector<HTMLInputElement>('input[name="password"]')?.value ?? "",
  );
  const confirm = String(
    form.querySelector<HTMLInputElement>('input[name="passwordConfirm"]')?.value ?? "",
  );
  if (password.length < 8) {
    setStatus("La contraseña debe tener al menos 8 caracteres.", "error");
    return;
  }
  if (password !== confirm) {
    setStatus("Las contraseñas no coinciden. Revísalas e intenta otra vez.", "error");
    return;
  }
  if (button) button.disabled = true;
  setStatus("Guardando tu contraseña…");
  try {
    const role = await resetPassword(token, password);
    setStatus("Contraseña guardada. Ya puedes entrar con tu correo.", "success");
    if (links) links.hidden = false;
    form.hidden = true;
    // Atajo al acceso que corresponde al rol, sin obligar.
    const target = role === "worker" ? "/portal/login.html" : "/crm/login.html";
    window.setTimeout(() => window.location.replace(target), 1800);
  } catch (error) {
    setStatus(errorMessage(error, "No pudimos guardar tu contraseña."), "error");
    if (button) button.disabled = false;
  }
});
