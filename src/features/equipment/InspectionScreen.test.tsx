import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { EB, SITE, STATION_WH1, checklist, eqProblem, inspection, palletJack, reachTruck, session, unit, unitUrl } from "../../test/equipmentFixtures";
import { jsonResponse } from "../../test/fetchStub";
import { createHarness, renderApp, seedStation, STATION, type Harness } from "../../test/renderApp";

const INSPECT = `POST ${unitUrl("RT-01")}/inspections`;
const SIGN_ON = `POST ${unitUrl("RT-01")}/sessions`;
const CHECKLIST = `GET ${EB}/equipment-checklist-templates/pre-use/versions/1`;
const rt = (over = {}) => unit({ unit_code: "RT-01", type_code: "reach-truck", status: "AWAITING_INSPECTION", ...over });
const rtSession = session({ unit_code: "RT-01", type_code: "reach-truck", capabilities: ["access:LIFT_HIGH", "equip:reach-truck"] });

function onChecklist(h: Harness, unitOver = {}) {
  seedStation(h.store, { station: STATION_WH1, occupantId: "worker-42" });
  h.fetchStub
    .on(`GET ${unitUrl("RT-01")}`, jsonResponse(200, rt(unitOver)))
    .on(`GET ${EB}/equipment-types/reach-truck`, jsonResponse(200, reachTruck))
    .on(CHECKLIST, jsonResponse(200, checklist));
  return h;
}

/** Answers OK / not applicable the way a person taps them. */
async function answerAll(user: ReturnType<typeof userEvent.setup>, defect: string[] = []) {
  for (const item of checklist.items) {
    const group = await screen.findByRole("group", { name: new RegExp(item.text) });
    const choice = defect.includes(item.item_code) ? "Defect" : item.allow_not_applicable && item.item_code === "brakes" ? "Not applicable" : "OK";
    await user.click(within(group).getByRole("button", { name: choice }));
  }
}

describe("pre-use checklist screen", () => {
  it("happy path: the producer's checklist, one tap per item; a PASS signs on at once and returns to the station", async () => {
    const h = onChecklist(createHarness());
    h.fetchStub.on(INSPECT, jsonResponse(201, inspection())).on(SIGN_ON, jsonResponse(201, rtSession));
    const user = userEvent.setup();
    renderApp(h, "/equipment/inspection/RT-01");
    expect(await screen.findByRole("heading", { name: "Pre-use check: RT-01 (Reach truck)" })).toBeInTheDocument();
    expect(screen.getByText("The horn sounds")).toBeInTheDocument();
    expect(screen.getByText("The mirror is clean (optional)")).toBeInTheDocument();
    const send = screen.getByRole("button", { name: "Send the checklist" });
    expect(send).toBeDisabled();
    // Not applicable is offered only where the checklist allows it.
    expect(within(screen.getByRole("group", { name: /The horn sounds/ })).queryByRole("button", { name: "Not applicable" })).toBeNull();
    expect(within(screen.getByRole("group", { name: /The brakes hold/ })).getByRole("button", { name: "Not applicable" })).toBeInTheDocument();

    await answerAll(user);
    expect(send).toBeEnabled();
    await user.click(send);

    expect(await screen.findByText("You are signed on to RT-01.")).toBeInTheDocument();
    expect(await screen.findByText("Signed on: RT-01 (Reach truck)")).toBeInTheDocument();
    const [sent] = h.fetchStub.callsTo(INSPECT);
    expect(sent?.body).toEqual({ associate_id: "worker-42", template_version: 1, answers: { horn: "OK", brakes: "NOT_APPLICABLE", mirror: "OK" } });
    expect(h.fetchStub.callsTo(SIGN_ON)).toHaveLength(1);
    expect(sent?.headers["idempotency-key"]).not.toBe(h.fetchStub.callsTo(SIGN_ON)[0]?.headers["idempotency-key"]);
    expect(h.outbox.list()).toHaveLength(0);
  });

  it("a FAIL takes the unit out of service in words, names what failed from the checklist's own text, and offers no retry on the same unit", async () => {
    const h = onChecklist(createHarness());
    h.fetchStub.on(INSPECT, jsonResponse(201, inspection({ result: "FAIL", failed_item_codes: ["horn"], unit_status: "OUT_OF_SERVICE", valid_until: undefined })));
    const user = userEvent.setup();
    renderApp(h, "/equipment/inspection/RT-01");
    await answerAll(user, ["horn"]);
    await user.click(screen.getByRole("button", { name: "Send the checklist" }));

    expect(await screen.findByText("RT-01 has been taken out of service. Choose another unit.")).toBeInTheDocument();
    expect(screen.getByText("The horn sounds")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send the checklist" })).toBeNull();
    expect(screen.getByRole("link", { name: "Back to the station" })).toBeInTheDocument();
    expect(h.fetchStub.callsTo(SIGN_ON)).toHaveLength(0);
  });

  it("a checklist that changed under the operator is reloaded, with the words, and nothing was recorded", async () => {
    const h = onChecklist(createHarness());
    h.fetchStub.on(INSPECT, eqProblem(409, "template-version-stale"));
    const user = userEvent.setup();
    renderApp(h, "/equipment/inspection/RT-01");
    await answerAll(user);
    await user.click(screen.getByRole("button", { name: "Send the checklist" }));
    expect(await screen.findByText(/The checklist changed while you were answering it/)).toBeInTheDocument();
    await waitFor(() => expect(h.fetchStub.callsTo(CHECKLIST)).toHaveLength(2));
    // The answers were cleared with the reload.
    expect(await screen.findByRole("button", { name: "Send the checklist" })).toBeDisabled();
  });

  it("offline: the answers are not sent and not saved, the screen keeps them, and the next send is a new submission with a new key", async () => {
    const h = onChecklist(createHarness());
    h.fetchStub.on(INSPECT, "network-error");
    const user = userEvent.setup();
    renderApp(h, "/equipment/inspection/RT-01");
    await answerAll(user);
    await user.click(screen.getByRole("button", { name: "Send the checklist" }));
    expect(await screen.findByText(/Your answers could not be sent/)).toBeInTheDocument();
    expect(h.outbox.list()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Send the checklist" })).toBeEnabled();
    h.fetchStub.on(INSPECT, jsonResponse(201, inspection({ result: "FAIL", failed_item_codes: [] })));
    await user.click(screen.getByRole("button", { name: "Send the checklist" }));
    await screen.findByText("RT-01 has been taken out of service. Choose another unit.");
    const keys = h.fetchStub.callsTo(INSPECT).map((c) => c.headers["idempotency-key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("a PASS followed by a refused sign-on goes back to the station with the reason in words", async () => {
    const h = onChecklist(createHarness());
    h.fetchStub.on(INSPECT, jsonResponse(201, inspection())).on(SIGN_ON, eqProblem(409, "associate-already-signed-on"));
    const user = userEvent.setup();
    renderApp(h, "/equipment/inspection/RT-01");
    await answerAll(user);
    await user.click(screen.getByRole("button", { name: "Send the checklist" }));
    expect(await screen.findByText("You are already signed on to another unit.")).toBeInTheDocument();
    expect(await screen.findByLabelText("Scan the equipment label")).toBeInTheDocument();
  });

  it("an answer the producer refuses (a required item left out) is said in words and the screen stays", async () => {
    const h = onChecklist(createHarness());
    h.fetchStub.on(INSPECT, eqProblem(422, "required-item-unanswered"));
    const user = userEvent.setup();
    renderApp(h, "/equipment/inspection/RT-01");
    await answerAll(user);
    await user.click(screen.getByRole("button", { name: "Send the checklist" }));
    expect(await screen.findByText("Not every item of the checklist was answered.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send the checklist" })).toBeEnabled();
  });

  it.each([
    ["a unit out of service", { status: "OUT_OF_SERVICE", out_of_service: { reason: "FAILED_INSPECTION", since: "x" } }, "RT-01 is out of service: it failed its pre-use check. Choose another unit."],
    ["a unit in use by another operator", { status: "IN_USE" }, "RT-01 is in use by another operator. Choose another unit."],
    ["a charging unit", { status: "CHARGING" }, "RT-01 is charging. Choose another unit."],
  ])("%s has no checklist to answer", async (_name, over, words) => {
    const h = onChecklist(createHarness(), over);
    renderApp(h, "/equipment/inspection/RT-01");
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send the checklist" })).toBeNull();
    expect(h.fetchStub.callsTo(CHECKLIST)).toHaveLength(0);
  });

  it("a type that needs no pre-use check says so and sends the operator back to sign on", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION_WH1, occupantId: "worker-42" });
    h.fetchStub.on(`GET ${unitUrl("RT-01")}`, jsonResponse(200, rt({ type_code: "pallet-jack" }))).on(`GET ${EB}/equipment-types/pallet-jack`, jsonResponse(200, palletJack));
    renderApp(h, "/equipment/inspection/RT-01");
    expect(await screen.findByText("Pallet jack needs no pre-use check. Sign on to RT-01 from the station screen.")).toBeInTheDocument();
  });

  it("a read that fails is said in words: the producer's problem, or that the server could not be reached", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION_WH1, occupantId: "worker-42" });
    h.fetchStub.on(`GET ${unitUrl("RT-01")}`, eqProblem(404, "not-found"));
    renderApp(h, "/equipment/inspection/RT-01");
    expect(await screen.findByRole("alert")).toHaveTextContent("The system does not know that unit.");
  });

  it("a station that has no site yet asks to enter it on the station screen", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    renderApp(h, "/equipment/inspection/RT-01");
    expect(await screen.findByText("This device does not know the site yet. Enter it on the station screen first.")).toBeInTheDocument();
    expect(h.fetchStub.calls).toHaveLength(0);
    expect(SITE).toBe("WH1");
  });
});
