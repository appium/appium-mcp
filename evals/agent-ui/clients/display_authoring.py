"""Generate or repair a standalone Python test using only the open screen."""
import argparse
import ast
from contextlib import contextmanager

import android_device
import calculator
import ios_settings
from device_turn import generate_test
from generated import checked_function, reproduce_missing
from repository import reject


def source(button, result, name, expected):
    return f"""def {name}(driver):
    driver.find_element({button[0]!r}, {button[1]!r}).click()
    assert driver.find_element({result[0]!r}, {result[1]!r}).text == {expected!r}
"""


@contextmanager
def prepared(device, scenario):
    if scenario == "mltply":
        with ios_settings.ios_session(device, "TheChelsUK.Mltply", port=8101,
                                      processArguments={"args": ["-continuousMode", "NO", "-timerDuration", "2"]}) as driver:
            driver.implicitly_wait(4)
            driver.find_element("accessibility id", "gearshape").click()
            assert driver.find_element("accessibility id", "Done").is_displayed()
            yield driver
    elif scenario == "sum":
        with ios_settings.ios_session(device, "io.appium.TestApp", port=8101) as driver:
            driver.find_element("accessibility id", "ComputeSumButton").click()
            for field, value in [("IntegerA", "2"), ("IntegerB", "3")]:
                driver.find_element("accessibility id", field).send_keys(value)
            assert driver.find_element("accessibility id", "Answer").text == "0"
            yield driver
    else:
        with calculator.prepared(device, "clear") as (driver, result):
            for key in ("2", "plus", "3"):
                driver.find_element("id", calculator.PREFIX + "btn_" + key).click()
            assert result.text == "2+3"
            yield driver


class DisplayBindings(ast.NodeTransformer):
    """Consume each temporary exactly once, in the immediately following statement."""

    def __init__(self):
        self.locals = {}

    def visit_Name(self, node):
        return self.locals.pop(node.id, node) if isinstance(node.ctx, ast.Load) else node

    def visit_Attribute(self, node):
        constants = {"By.ID": "id", "AppiumBy.ID": "id", "AppiumBy.ACCESSIBILITY_ID": "accessibility id"}
        if isinstance(node.value, ast.Name):
            value = constants.get(node.value.id + "." + node.attr)
            if value:
                return ast.Constant(value)
        return self.generic_visit(node)


def checked_display(proposal, trusted, name):
    """Compare the normalized program and only replay the trusted function."""
    if not isinstance(proposal, str) or len(proposal) > 2048 or not proposal.isascii():
        raise ValueError("Invalid proposal")
    tree = ast.parse(proposal)
    if len(tree.body) != 1 or not isinstance(tree.body[0], ast.FunctionDef):
        raise ValueError("Expected a test function")
    fn = tree.body[0]
    bindings = DisplayBindings()
    body = []
    for statement in fn.body:
        bindings.visit(statement)
        if bindings.locals:
            raise ValueError("Unused or reordered local")
        if isinstance(statement, ast.Assign) and len(statement.targets) == 1 and isinstance(statement.targets[0], ast.Name):
            key = statement.targets[0].id
            if key in {"driver", "By", "AppiumBy"}:
                raise ValueError("Shadowed binding")
            bindings.locals[key] = statement.value
        else:
            body.append(statement)
    # Literal messages have no side effects. Both operands are plain strings.
    if body and isinstance(body[-1], ast.Assert):
        assertion = body[-1]
        if isinstance(assertion.msg, ast.Constant) and isinstance(assertion.msg.value, str):
            assertion.msg = None
        test = assertion.test
        if (isinstance(test, ast.Compare) and len(test.ops) == 1
                and isinstance(test.ops[0], ast.Eq) and isinstance(test.left, ast.Constant)):
            test.left, test.comparators[0] = test.comparators[0], test.left
    fn.body = body
    if bindings.locals:
        raise ValueError("Trailing assignment")
    return checked_function(tree, trusted, name)


def evaluate(device, repair, mltply):
    print("Starting setup")
    ios = not device.startswith("emulator-")
    if ios or mltply:
        ios_settings.require_simulator(device)
    name, expected = "test_sum", "5"
    if mltply:
        name, expected = "test_timer", "02:00"
        scenario, url = "mltply", ios_settings.URL
        button = ("accessibility id", "Done")
        answer = ("accessibility id", "timerLabel")
        stale = ("accessibility id", "oldTimer")
    elif ios:
        scenario = "sum"
        url = ios_settings.URL
        button = ("accessibility id", "ComputeSumButton")
        answer = ("accessibility id", "Answer")
        stale = ("accessibility id", "OldSum")
    else:
        android_device.verify_release(device, calculator.PACKAGE, "1.3.0", 9)
        scenario, url = "androidSum", android_device.URL
        button = ("id", calculator.PREFIX + "btn_equals")
        answer = ("id", calculator.PREFIX + "result")
        stale = ("id", calculator.PREFIX + "old_sum")
    previous = source(button, stale, name, expected) if repair else None
    if previous:
        with prepared(device, scenario) as driver:
            broken = checked_function(previous, previous, name)
            reproduce_missing(driver, broken, stale, answer)
            assert driver.find_element(*answer).text == expected
    with prepared(device, scenario) as driver:
        print("Agent ready")
        result = generate_test(scenario, driver.session_id, url, previous)
        if driver.find_element(*answer).text != expected:
            reject("outcome")
        print("Display matched")
    try:
        test = checked_display(result, source(button, answer, name, expected), name)
    except SyntaxError:
        reject("syntax")
    except ValueError:
        reject("scope")
    print("Review accepted")
    with prepared(device, scenario) as driver:
        test(driver)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument("device")
    parser.add_argument("--repair", action="store_true")
    parser.add_argument("--mltply", action="store_true")
    evaluate(**vars(parser.parse_args()))
