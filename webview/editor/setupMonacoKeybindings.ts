import * as monaco from 'monaco-editor'

// Alt+Up/Down navigate between conflicts; Monaco would also move the line.
monaco.editor.addKeybindingRules([
    {
        keybinding: monaco.KeyMod.Alt | monaco.KeyCode.UpArrow,
        command: '-editor.action.moveLinesUpAction',
    },
    {
        keybinding: monaco.KeyMod.Alt | monaco.KeyCode.DownArrow,
        command: '-editor.action.moveLinesDownAction',
    },
])
