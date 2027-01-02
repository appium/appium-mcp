import unittest
from textwrap import dedent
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

    def test_java_replays_the_verified_strategy(self):
        trusted = statements("java", BUTTON, ANSWER)
        direct = f'''driver.findElement(By.id("{BUTTON}")).click();
if (!driver.findElement(By.id("{ANSWER}")).getText().equals("5")) throw new AssertionError();'''
        alternative = f'''driver.findElement(By.id("{BUTTON}")).click();
if (!"5".equals(driver.findElement(By.id("{ANSWER}")).getText())) {{ throw new AssertionError("wrong"); }}'''
        self.assertEqual(dedent(check_syntax("java", trusted, alternative)), direct)
        local = direct.splitlines()[0] + f'''
String actual = driver.findElement(By.id("{ANSWER}")).getText();
if (!"5".equals(actual)) {{ throw new AssertionError("wrong " + actual); }}'''
        self.assertEqual(dedent(check_syntax("java", trusted, local)), direct)
        mixed = trusted.splitlines()[0].strip() + "\n" + direct.splitlines()[1]
        self.assertEqual(dedent(check_syntax("java", trusted, mixed)), mixed)
        for invalid in (
            local.replace(" + actual", " + driver.quit()"),
            local.replace("equals(actual)", "equals(other)"),
            alternative.replace("!", ""),
            alternative.replace('"wrong"', 'driver.quit()'),
            alternative.replace("throw new AssertionError", "new AssertionError"),
            alternative.replace("throw new", "driver.quit(); throw new"),
            alternative.replace(ANSWER, BUTTON),
            alternative + " else driver.quit();",
            alternative + "} void extra(){",
        ):
            with self.assertRaises(ValueError):
                check_syntax("java", trusted, invalid)

    def test_ruby_positional_xpath_and_literal_failure(self):
        trusted = statements("ruby", BUTTON, ANSWER)
        alternative = trusted.replace("xpath: ", ":xpath, ").replace("raise unless", "raise 'wrong' unless")
        check_syntax("ruby", trusted, alternative)
        local = trusted.splitlines()[0] + f"""
actual = driver.find_element(:xpath, "//*[@resource-id='{ANSWER}']").text
raise "wrong #{{actual}}" unless '5' == actual"""
        check_syntax("ruby", trusted, local)
        check_syntax("ruby", trusted, local.replace("#{actual}", "#{actual.inspect}"))
        for invalid in (
            local.replace("#{actual}", "#{driver.quit}"),
            local.replace("#{actual}", "#{driver.inspect}"),
            local.replace("#{actual}", "#{actual.inspect(driver.quit)}"),
            local.replace("#{actual}", "#{actual.inspect { driver.quit }}"),
            local.replace("#{actual}", "#{actual.clear}"),
            local.replace("#{actual}", "#{actual; driver.quit}"),
            local.replace("== actual", "== other"),
            alternative.replace(":xpath", ":id"),
            alternative.replace("'wrong'", "driver.quit"),
            alternative.replace("unless", "if"),
            alternative.replace("==", "!="),
        ):
            with self.assertRaises(ValueError):
                check_syntax("ruby", trusted, invalid)

    def test_wdio_message_must_be_static(self):
        trusted = statements("wdio", BUTTON, ANSWER)
        check_syntax("wdio", trusted, trusted.replace("'5');", "'5', 'wrong');"))
        with self.assertRaises(ValueError):
            check_syntax("wdio", trusted, trusted.replace("'5');", "'5', driver.quit());"))

    @patch("sum_clients.tempfile.TemporaryDirectory")
    def test_rejected_code_never_reaches_client(self, directory):
        for language in FILES:
            code = statements(language, BUTTON, ANSWER)
            for other in (code + "\nextra();", code.replace(ANSWER, STALE), code.replace("5", "6"),
                          code.replace(BUTTON, ANSWER), code + "(", "x" * 2049):
                with self.subTest(language=language), self.assertRaises(ValueError):
                    run_client(language, "emulator-1", other)
        directory.assert_not_called()
