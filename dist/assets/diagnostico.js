const areas = {
  crm: {
    name: "Atendimento e vendas",
    appId: "cph",
    solution: "Acompanhe orçamentos e organize os retornos de pacientes na jornada comercial.",
  },
  adm: {
    name: "Acompanhamento clínico",
    appId: "adm",
    solution: "Organize as etapas dos tratamentos e acompanhe os retornos e as manutenções.",
  },
  finance: {
    name: "Financeiro",
    appId: "finance",
    solution: "Acompanhe parcelas, boletos em aberto e negociações de cobrança em um só lugar.",
  },
  cpe: {
    name: "Materiais e laboratório",
    appId: "cpe",
    solution: "Acompanhe as peças protéticas nos laboratórios e consulte o catálogo de materiais.",
  },
  rh: {
    name: "Gestão da equipe",
    appId: "rh",
    solution: "A proposta do RE-HUMAN é reunir o ponto e o banco de horas no portal de RH.",
  },
};

const questions = [
  { area: "crm", prompt: "Com que frequência um paciente fica sem retorno depois de receber um orçamento?" },
  { area: "adm", prompt: "Com que frequência a equipe tem dificuldade para saber qual é a próxima etapa de um tratamento?" },
  { area: "finance", prompt: "Com que frequência você tem dificuldade para descobrir quais parcelas estão em aberto?" },
  { area: "cpe", prompt: "Com que frequência fica difícil saber se uma peça protética já voltou do laboratório?" },
  { area: "rh", prompt: "Com que frequência é trabalhoso conferir o ponto ou o saldo de horas da equipe?" },
  { area: "crm", prompt: "Com que frequência a equipe perde de vista quais orçamentos ainda estão em negociação?" },
  { area: "adm", prompt: "Com que frequência uma manutenção passa do prazo por falta de acompanhamento?" },
  { area: "finance", prompt: "Com que frequência uma cobrança atrasa ou o registro de uma negociação se perde?" },
  { area: "cpe", prompt: "Com que frequência a equipe tem dificuldade para localizar ou acompanhar um pedido de materiais?" },
  { area: "rh", prompt: "Com que frequência pedidos de férias e ausências ficam espalhados entre mensagens e arquivos?" },
];
const maxAnswer = 4;
const answers = Array(questions.length).fill(null);

const trigger = document.querySelector("#open-diagnosis");
const dialog = document.querySelector("#diagnosis");
const questionPanel = document.querySelector("#diagnosis-question-panel");
const form = document.querySelector("#diagnosis-form");
const questionTitle = document.querySelector("#diagnosis-question");
const progress = document.querySelector("#diagnosis-progress");
const progressLabel = document.querySelector("#diagnosis-progress-label");
const choices = Array.from(form.querySelectorAll("input[name='difficulty']"));
const previous = document.querySelector("#diagnosis-previous");
const next = document.querySelector("#diagnosis-next");
const results = document.querySelector("#diagnosis-results");
const resultLabel = document.querySelector("#diagnosis-result-label");
const resultTitle = document.querySelector("#diagnosis-result-title");
const resultPercent = document.querySelector("#diagnosis-result-percent");
const recommendations = document.querySelector("#diagnosis-recommendations");
const recommendationList = document.querySelector("#diagnosis-recommendation-list");
const scoreList = document.querySelector("#diagnosis-scores");
let step = 0;
let completed = false;

function showQuestion() {
  const current = step + 1;
  questionPanel.hidden = false;
  results.hidden = true;
  progress.max = questions.length;
  progress.value = current;
  progressLabel.textContent = "Pergunta " + current + " de " + questions.length;
  questionTitle.textContent = questions[step].prompt;
  previous.disabled = step === 0;
  next.textContent = current === questions.length ? "Ver meu diagnóstico" : "Continuar";

  for (const choice of choices) {
    choice.checked = choice.value === answers[step];
  }

  dialog.scrollTop = 0;
  questionTitle.focus();
}

function rankAreas() {
  const answered = Object.fromEntries(Object.keys(areas).map((key) => [key, []]));

  questions.forEach(({ area }, index) => {
    const answer = answers[index];
    if (answer !== null && answer !== "na") answered[area].push(Number(answer));
  });

  return Object.entries(areas).map(([key, area]) => {
    const values = answered[key];
    const total = values.reduce((sum, value) => sum + value, 0);
    const percent = values.length ? Math.round(100 * total / (maxAnswer * values.length)) : null;
    return { key, ...area, percent };
  }).sort((first, second) => (second.percent ?? -1) - (first.percent ?? -1));
}

function element(tag, className, label) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label !== undefined) node.textContent = label;
  return node;
}

function scoreRow(area) {
  const row = element("li", "diagnosis-score");
  const label = element("span", "diagnosis-score-name", area.name);
  const value = element("span", "diagnosis-score-value", area.percent === null ? "Não se aplica" : area.percent + "%");
  row.append(label, value);

  if (area.percent !== null) {
    const bar = element("progress", "diagnosis-bar");
    bar.max = 100;
    bar.value = area.percent;
    bar.setAttribute("aria-label", area.name);
    bar.setAttribute("aria-hidden", "true");
    row.append(bar);
  }

  return row;
}

function recommendationCard(area) {
  const app = document.getElementById(area.appId);
  const appName = app.querySelector("h3").textContent;
  const state = app.querySelector(".app-status")?.textContent;
  const card = element("article", "diagnosis-recommendation");
  const description = element("p", "", area.solution);
  const actions = element("div", "diagnosis-recommendation-actions");
  const link = element("a", "app-link diagnosis-catalog-link", "Ver no catálogo");
  link.href = "#" + area.appId;
  link.setAttribute("aria-label", "Ver " + appName + " no catálogo");

  card.append(element("h5", "", appName));
  if (state) card.append(element("span", "diagnosis-app-state", state));
  const plan = document.getElementById("plan-" + area.key);
  if (plan) {
    const planLink = element("a", "app-link", "Ver plano");
    planLink.href = "#" + plan.id;
    planLink.setAttribute("aria-label", "Ver plano do " + appName);
    actions.append(planLink);
  }
  actions.append(link);
  card.append(description, actions);
  return card;
}

function showResults() {
  const ranked = rankAreas();
  const highest = ranked[0].percent;
  const leaders = highest > 0 ? ranked.filter((area) => area.percent === highest) : [];

  questionPanel.hidden = true;
  results.hidden = false;
  resultPercent.hidden = leaders.length === 0;
  recommendations.hidden = leaders.length === 0;

  if (leaders.length) {
    resultLabel.textContent = "Maior dificuldade";
    resultTitle.textContent = leaders.length === 1 ? leaders[0].name : leaders.length + " áreas com a mesma pontuação";
    resultPercent.textContent = highest + "%";
  } else {
    resultLabel.textContent = "Seu resultado";
    resultTitle.textContent = highest === null
      ? "Nenhuma das áreas se aplicou à sua clínica"
      : "Você não indicou dificuldades nas áreas avaliadas";
  }

  recommendationList.replaceChildren(...leaders.map(recommendationCard));
  scoreList.replaceChildren(...ranked.map(scoreRow));
  dialog.scrollTop = 0;
  resultTitle.focus();
}

if (typeof dialog.showModal === "function") {
  trigger.hidden = false;
  trigger.addEventListener("click", () => {
    dialog.showModal();
    if (completed) showResults();
    else showQuestion();
  });

  form.addEventListener("change", (event) => {
    answers[step] = event.target.value;
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    answers[step] = new FormData(form).get("difficulty");

    if (step === questions.length - 1) {
      completed = true;
      showResults();
      return;
    }

    step += 1;
    showQuestion();
  });

  previous.addEventListener("click", () => {
    step -= 1;
    showQuestion();
  });

  document.querySelector("#diagnosis-restart").addEventListener("click", () => {
    answers.fill(null);
    step = 0;
    completed = false;
    showQuestion();
  });

  recommendationList.addEventListener("click", (event) => {
    const link = event.target.closest("a");
    if (!link) return;
    if (link.classList.contains("diagnosis-catalog-link")) {
      document.dispatchEvent(new Event("reset-app-catalog"));
    }
    dialog.close();
  });
}
