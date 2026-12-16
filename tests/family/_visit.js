import assert from "node:assert/strict";
import { setup } from "../helpers.js";

export async function visit(demo = "grandma") {
  const { db, request, app } = await setup({ patients: 0 });
  const r = await request("POST", "/api/auth/login", { demo });
  const cookie = r.headers["set-cookie"].split(";")[0];
  const me = (await request("GET", "/api/auth/me", null, { cookie })).json();
  const pid = me.active_patient_id;
  const send = async (path, body) => {
    const res = await request(body ? "POST" : "GET", "/api/patients/" + pid + "/" + path, body, { cookie });
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  };
  const ask = (text, ids, page) => send("assistant/messages", { text, document_ids: ids, page });
  const tool = async (name, body) => (await send("tools/" + name, body)).data;
  return { db, pid, app, send, ask, tool, grandma: me.caregiver.id };
}
