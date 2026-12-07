import { element, link, notice } from "./hub-common.js";

const units = { salto: "Salto", sorocaba: "Sorocaba" };
const specialties = [
  ["", "Selecione se aplicável"], ["cirurgia", "Cirurgia"], ["clinica", "Clínica geral"],
  ["dtm", "DTM"], ["endodontia", "Endodontia"], ["estetica", "Estética"],
  ["implantodontia", "Implantodontia"], ["ortodontia", "Ortodontia"],
  ["ppfAnterior", "PPF anterior"], ["protese", "Prótese"],
];

function field(text, control, className = "") {
  const label = element("label", className, text);
  label.append(control);
  return label;
}

export function showNezvaDentistRequest(panel, params) {
  const url = new URL(location.href);
  const handoff = new URLSearchParams(url.hash.slice(1)).get("handoff");
  if (url.hash) history.replaceState(history.state, "", url.pathname + url.search);
  const unit = params.get("unidade");
  const heading = element("div", "heading");
  heading.append(element("h1", "", "Solicitar cadastro de dentista"));
  panel.append(heading);
  const form = element("form", "admin-box");
  panel.append(form);
  if (!Object.hasOwn(units, unit) || !handoff || !/^[\w-]{43}$/.test(handoff)) {
    form.append(element("p", "", "Abra novamente a solicitação pelo Planejamento do NEZVA para confirmar seu acesso à unidade."),
      link("/suporte/?novo=1&sistema=nezva", "Abrir outro chamado", "secondary"));
    return;
  }

  heading.append(element("p", "", "NEZVA · " + units[unit]));
  const name = element("input");
  name.name = "name";
  name.required = true;
  name.minLength = 3;
  name.maxLength = 120;
  const specialty = element("select");
  specialty.name = "specialty";
  for (const [value, label] of specialties) {
    const option = element("option", "", label);
    option.value = value;
    specialty.append(option);
  }
  const evaluator = element("input");
  evaluator.type = "checkbox";
  const evaluationField = element("label", "check");
  evaluationField.append(evaluator, document.createTextNode("Também é dentista avaliador"));
  const notes = element("textarea");
  notes.rows = 3;
  notes.maxLength = 1000;
  const submit = element("button", "primary", "Enviar solicitação");
  submit.type = "submit";
  const feedback = element("p", "notice");
  feedback.role = "status";
  feedback.hidden = true;
  form.append(field("Nome do dentista", name), field("Especialidade", specialty), evaluationField, field("Observação", notes), feedback, submit);

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    notice(feedback, "");
    try {
      const result = await fetch("/api/nezva-dentist-request", {
        method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handoff, unit, name: name.value, specialty: specialty.value || null, evaluator: evaluator.checked, note: notes.value }),
      });
      const data = await result.json().catch(() => null);
      if (!result.ok || !data?.ok) throw new Error(data?.error || "O NEZVA não confirmou a solicitação. Tente novamente.");
      form.replaceChildren(element("h2", "", "Solicitação enviada"),
        element("p", "", "O suporte pode aprovar o cadastro do dentista no Hub."),
        link("/suporte/?novo=1&sistema=nezva", "Abrir outro chamado", "secondary"));
    } catch (error) {
      notice(feedback, error.message);
      submit.disabled = false;
    }
  });
}
