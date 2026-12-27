/** @jest-environment node */
/** `/key` ведёт в форму ключа Roblox с уже отмеченными правами — её переносят в свой браузер руками. */
const redirect = jest.fn((url: string) => { throw new Error(`REDIRECT ${url}`); });
jest.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));

import { GET } from "@/app/key/route";
import { KEY_FORM_URL, KEY_SHORT_URL } from "../../bots/shared/key-steps";

it("короткий адрес — это наш /key, и он открывает ту же форму, что кнопка", () => {
  expect(new URL(KEY_SHORT_URL).pathname).toBe("/key");
  expect(() => GET()).toThrow(`REDIRECT ${KEY_FORM_URL}`);
  expect(new URL(KEY_FORM_URL).hostname).toMatch(/(^|\.)roblox\.com$/);
});
