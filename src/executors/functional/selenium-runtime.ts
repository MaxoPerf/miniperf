// Fixed Selenium operations. All scenario strings enter this module as JSON data.
export const seleniumRuntime = String.raw`
import re
import time
from selenium.webdriver.support import expected_conditions as conditions
from selenium.webdriver.support.ui import Select, WebDriverWait

STRATEGIES = {'id': By.ID, 'xpath': By.XPATH, 'css': By.CSS_SELECTOR,
              'linktext': By.LINK_TEXT, 'name': By.NAME}

def resolve_variables(text, variables):
    def lookup(match):
        if match[1] not in variables:
            raise ValueError('Undefined Selenium journey variable')
        return variables[match[1]]
    return re.sub(r'\$\{([^{}]+)\}', lookup, text)

def first_locator(driver, locators):
    return next((locator for locator in locators if driver.find_elements(*locator)), None)

def wait_for(driver, condition, locators, timeout):
    negative = condition.startswith('not')
    name = condition[3:] if negative else condition
    predicate = {'present': conditions.presence_of_element_located,
                 'visible': conditions.visibility_of_element_located,
                 'clickable': conditions.element_to_be_clickable}[name]
    deadline = time.monotonic() + timeout
    if negative:
        present = [locator for locator in locators if driver.find_elements(*locator)]
        for locator in present:
            WebDriverWait(driver, max(0, deadline - time.monotonic())).until_not(predicate(locator))
    else:
        locator = WebDriverWait(driver, timeout).until(lambda browser: first_locator(browser, locators))
        WebDriverWait(driver, max(0, deadline - time.monotonic())).until(predicate(locator))

def find_element(driver, locators, timeout):
    locator = first_locator(driver, locators)
    if locator:
        return driver.find_element(*locator)
    driver.implicitly_wait(timeout)
    try:
        return driver.find_element(*locators[0])
    finally:
        driver.implicitly_wait(0)

def run_journey(driver, config, host_assert):
    variables = dict(config['variables'])
    for action in config['actions']:
        kind = action['kind']
        if kind == 'hostAssertion':
            host_assert(driver, action['value'])
            continue
        value = resolve_variables(action['value'], variables) if 'value' in action else None
        if kind == 'go':
            if not re.match(r'^https?://', value, re.I):
                raise ValueError('Invalid Selenium URL')
            driver.get(value)
        elif kind == 'storeTitle':
            variables[action['variable']] = driver.title
        elif kind == 'storeString':
            variables[action['variable']] = value
        elif kind == 'assertTitle':
            if driver.title != value:
                raise AssertionError('Selenium title assertion failed')
        else:
            locators = [(STRATEGIES[entry['by']], resolve_variables(entry['selector'], variables))
                        for entry in action['locators']]
            if kind == 'waitFor':
                wait_for(driver, action['condition'], locators, action['timeout'])
                continue
            element = find_element(driver, locators, config['timeout'])
            if kind == 'click':
                element.click()
            elif kind == 'type':
                element.clear()
                element.send_keys(value)
            elif kind == 'select':
                Select(element).select_by_visible_text(value)
            else:
                attribute = 'innerText' if kind in ('storeText', 'assertText') else 'value'
                actual = element.get_attribute(attribute)
                if kind in ('storeText', 'storeValue'):
                    variables[action['variable']] = actual
                elif actual.strip() != value.strip():
                    raise AssertionError('Selenium element assertion failed')
`;
