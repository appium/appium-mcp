import unittest
from unittest.mock import patch

from sum_clients import ANSWER, BUTTON, FILES, STALE, run_client, statements
from syntax_check import check_syntax


class SyntaxTest(unittest.TestCase):
    def test_same_statements_with_alternative_formatting(self):
        for language in FILES:
            code = statements(language, BUTTON, ANSWER)
            alternative = code.strip().replace("\n", "\n\n")
            if language == "wdio":
                alternative = alternative.replace("'", '"').replace(";", "")
            elif language == "java":
                alternative = alternative.replace("By.xpath(", "By.xpath(\n")
            else:
                alternative = alternative.replace("'5'", '"5"')
            with self.subTest(language=language):
                check_syntax(language, code, alternative)

    def test_wdio_local_bindings_preserve_the_element_and_order(self):
        trusted = statements("wdio", BUTTON, ANSWER)
        proposal = f"""
const button = await driver.$("id={BUTTON}");
await button.click();
const output = await driver.$("id={ANSWER}");
const text = await output.getText();
assert.strictEqual(text, "5");
"""
        check_syntax("wdio", trusted, proposal)
        for invalid in (
            proposal.replace("output.getText", "button.getText"),
            proposal.replace("await button.click", "button.click"),
            proposal.replace("await output.getText", "output.getText"),
            proposal.replace("button.click", "button?.click"),
            proposal.replace("strictEqual", "notEqual"),
            proposal + "const unused = 'x';",
            proposal + "await button.click();",
            proposal.replace("const text", "const driver"),
        ):
            with self.assertRaises(ValueError):
                check_syntax("wdio", trusted, invalid)

    @patch("sum_clients.tempfile.TemporaryDirectory")
    def test_rejected_code_never_reaches_client(self, directory):
        for language in FILES:
            code = statements(language, BUTTON, ANSWER)
            for other in (code + "\nextra();", code.replace(ANSWER, STALE), code.replace("5", "6"),
                          code.replace(BUTTON, ANSWER), code + "(", "x" * 2049):
                with self.subTest(language=language), self.assertRaises(ValueError):
                    run_client(language, "emulator-1", other)
        directory.assert_not_called()
