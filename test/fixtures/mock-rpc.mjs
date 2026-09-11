let buffer = "";
function handle(line) {
  const command = JSON.parse(line);
  if (command.type === "event") {
    process.stdout.write(`${JSON.stringify({ type: "agent_settled", reason: "mock" })}\n`);
    process.stdout.write(`${JSON.stringify({ type: "response", id: command.id, command: command.type, success: true, data: { accepted: true } })}\n`);
  } else if (command.type === "invalid") {
    process.stdout.write("not-json\n");
    process.stdout.write(`${JSON.stringify({ type: "response", id: command.id, command: command.type, success: true, data: { recovered: true } })}\n`);
  } else if (command.type !== "hang") {
    const response = `${JSON.stringify({ type: "response", id: command.id, command: command.type, success: true, data: { echoed: command.type } })}\n`;
    const middle = Math.floor(response.length / 2);
    process.stdout.write(response.slice(0, middle));
    setTimeout(() => process.stdout.write(response.slice(middle)), 5);
  }
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) handle(line);
  }
});
process.stdin.resume();
const keepAlive = setInterval(() => {}, 1000);
process.stdin.on("end", () => process.stderr.write("MOCK_STDIN_END\n"));
