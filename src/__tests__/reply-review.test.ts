import { reviewRows } from "@/lib/reply-review";

const at = new Date("2026-12-16T00:00:00Z");
const wb = {at, channel:"wb_chat", kind:"wb" as const, number:"12345", code:null, text:"Вопрос"};

test("Сверка WB исключает эхо ответов и не раскрывает текст", () => {
  expect(reviewRows([wb,{...wb,text:"[Ответ] от продавца"}])).toEqual([
    {at:at.toISOString(), channel:"wb_chat",kind:"wb",number:"12345",code:null}
  ]);
});

test("Передачи без кода и пропуски остаются на виду", () => {
  expect(reviewRows([{...wb,channel:"tg_pa",kind:"escalate",number:null},{...wb,channel:"vk_bot",kind:"ignore",number:null}])
    .map(r=>r.kind)).toEqual(["escalate","ignore"]);
});
