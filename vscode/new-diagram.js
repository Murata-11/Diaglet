'use strict';

function registerNewDiagram(vscode) {
  return vscode.commands.registerCommand('diaglet.newDiagram', async () => {
    const document = await vscode.workspace.openTextDocument();
    await vscode.commands.executeCommand('vscode.openWith', document.uri, 'diaglet.diagramEditor', { preview: false });
  });
}

module.exports = { registerNewDiagram };
