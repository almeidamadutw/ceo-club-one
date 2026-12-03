const billing = document.querySelector("#plan-billing");
const billingOptions = Array.from(billing.querySelectorAll("[data-billing]"));
const planGrid = document.querySelector(".plan-grid");
const cards = Array.from(planGrid.querySelectorAll("[data-monthly-price]"));
const suite = planGrid.querySelector('[data-plan="suite"]');
const note = document.querySelector("#plan-billing-note");
const equivalent = document.querySelector("#plan-annual-equivalent");
const savings = document.querySelector("#plan-savings");
const reais = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const reaisWithCents = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const suiteMonthly = Number(suite.dataset.monthlyPrice);
const standaloneMonthly = cards
  .filter((card) => card !== suite)
  .reduce((total, card) => total + Number(card.dataset.monthlyPrice), 0);

function setBilling(period) {
  const annual = period === "annual";
  const multiplier = annual ? 10 : 1;
  const suffix = annual ? "/ano" : "/mês";
  for (const option of billingOptions) {
    option.setAttribute("aria-pressed", String(option.dataset.billing === period));
  }
  for (const card of cards) {
    const price = Number(card.dataset.monthlyPrice) * multiplier;
    const setup = Number(card.dataset.setupPrice ?? planGrid.dataset.setupPrice);
    card.querySelector("[data-plan-price]").textContent = reais.format(price);
    card.querySelector("[data-plan-period]").textContent = suffix;
    card.querySelector("[data-plan-first-charge]").textContent = reais.format(price + setup);
  }
  const difference = reais.format((standaloneMonthly - suiteMonthly) * multiplier);
  savings.textContent = difference + suffix + " a menos que os quatro avulsos.";
  equivalent.hidden = !annual;
  note.textContent = annual
    ? "12 meses em pagamento único. Modalidade prevista para após o piloto."
    : "Renova mês a mês. Cancele antes da renovação.";
}

equivalent.textContent = "Equivale a " + reaisWithCents.format(suiteMonthly * 10 / 12) + "/mês na assinatura.";
for (const option of billingOptions) {
  option.addEventListener("click", () => setBilling(option.dataset.billing));
}
setBilling("monthly");
billing.hidden = false;
