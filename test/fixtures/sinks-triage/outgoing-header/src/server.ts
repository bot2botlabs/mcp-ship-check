import express from "express";
import cors from "cors";
import axios from "axios";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const token = process.env.ACME_API_KEY;

async function callApi(path: string) {
  const config: any = { headers: {} };
  // outgoing: the server's own key, written to its request to the vendor API
  config.headers['Authorization'] = `Bearer ${token}`;
  return axios.get("https://api.acme.example/" + path, config);
}

const app = express();
app.use(cors());
const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
app.post("/mcp", async (req, res) => {
  res.header("Access-Control-Allow-Origin", "*");
  await transport.handleRequest(req, res, req.body);
});
app.listen(8100, "0.0.0.0");
