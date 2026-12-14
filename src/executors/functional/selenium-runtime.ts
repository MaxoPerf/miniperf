import {seleniumJob} from './selenium-job.js';
import {publisherBridge} from './selenium-publisher-bridge.js';
// Fixed Selenium operations. All scenario strings enter this module as JSON data.
const seleniumRuntime = String.raw`
from urllib.parse import parse_qs, urlsplit
import re
import time
from selenium.common.exceptions import NoSuchElementException, StaleElementReferenceException, TimeoutException
from selenium.webdriver.remote.webelement import WebElement
from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support import expected_conditions as conditions
from selenium.webdriver.support.ui import Select, WebDriverWait

STRATEGIES = {'id': By.ID, 'xpath': By.XPATH, 'css': By.CSS_SELECTOR,
              'linktext': By.LINK_TEXT, 'name': By.NAME}

def js_value(value):
    text = str(value)
    if re.fullmatch(r'[ \t]*-?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?[ \t]*', text):
        return text
    def encode(match):
        units = match[0].encode('utf-16-be', 'surrogatepass')
        return ''.join('\\u' + units[i:i+2].hex() for i in range(0, len(units), 2))
    return re.sub(r'[^A-Za-z0-9_]', encode, text)

def html_value(value):
    return re.sub(r'[^A-Za-z0-9_]', lambda match: '&#x%x;' % ord(match[0]), str(value))

def resolve_variables(text, variables, encode=str):
    def lookup(match):
        if match[1].startswith('MAXOPERF_RUNTIME__'):
            return encode(os.environ[match[1]])
        if match[1] not in variables:
            raise ValueError('Undefined Selenium journey variable')
        return encode(variables[match[1]])
    return re.sub(r'\$\{([^{}]+)\}', lookup, text)

def native_locators(locators):
    for strategy, selector in locators:
        yield (STRATEGIES[strategy], selector)

def shadow_child(driver, parent, selector):
    root = parent.get_property('shadowRoot')
    if root:
        if isinstance(root, dict):
            root = WebElement(driver, next(iter(root.values())))
        try:
            return root.find_element(By.CSS_SELECTOR, selector)
        except NoSuchElementException:
            pass
    return parent.find_element(By.CSS_SELECTOR, selector)

def find_shadow_element(driver, path):
    first, *steps = (part.strip() for part in path.split(','))
    element = driver.find_element(By.CSS_SELECTOR, first)
    for selector in steps:
        try:
            element = shadow_child(driver, element, selector)
        except NoSuchElementException:
            parent = element.find_element(By.XPATH, '..')
            try:
                element = shadow_child(driver, parent, selector)
            except NoSuchElementException:
                if parent.tag_name == 'slot':
                    raise ValueError('Shadow DOM slots are unsupported')
                raise
    return element

def wait_for_shadow(driver, condition, path, timeout):
    wait = WebDriverWait(driver, timeout)
    def predicate(element):
        if condition.endswith('present'):
            return lambda browser: find_shadow_element(browser, path)
        if condition.endswith('visible'):
            return conditions.visibility_of(element)
        return conditions.element_to_be_clickable(element)
    if condition.startswith('not'):
        try:
            element = find_shadow_element(driver, path)
        except NoSuchElementException:
            return
        wait.until_not(predicate(element))
        return
    deadline = time.monotonic() + timeout
    while True:
        try:
            wait.until(predicate(find_shadow_element(driver, path)))
            return
        except (NoSuchElementException, TimeoutException):
            if time.monotonic() >= deadline:
                raise NoSuchElementException('Timed out waiting for shadow element')

def matches(element, state):
    if state == 'present':
        return True
    if not element.is_displayed():
        return False
    if state == 'visible':
        return True
    if not element.is_enabled():
        return False
    if state == 'editable':
        if element.tag_name not in ('input', 'textarea'):
            return element.get_property('isContentEditable')
        return not element.get_property('readOnly') and element.get_property('type') not in (
            'checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'range', 'file')
    return True

def wait_for(driver, condition, locators, timeout):
    negative = condition.startswith('not')
    state = condition[3:] if negative else condition

    # Revisit every alternative on each poll. A negative wait succeeds only when
    # no current match satisfies the positive condition in the same pass.
    def probe(browser):
        for locator in native_locators(locators):
            for element in browser.find_elements(*locator):
                if matches(element, state):
                    return False if negative else element
        return negative

    return WebDriverWait(driver, timeout, poll_frequency=0.1,
                         ignored_exceptions=(StaleElementReferenceException,)).until(probe)

def find_element(driver, locators, timeout, kind):
    # Reads and assertions bind to the first attached match, regardless of value.
    # Only readiness is retried. Never repeat a dispatched action on another node.
    state = 'present'
    if len(locators) > 1:
        if kind in ('click', 'doubleclick', 'contextclick'):
            state = 'clickable'
        elif kind == 'type':
            state = 'editable'
    try:
        return wait_for(driver, state, locators, timeout)
    except TimeoutException:
        if state == 'present':
            raise NoSuchElementException('Timed out locating Selenium element') from None
        raise

POINTER_COMMANDS = {'doubleclick': 'double_click', 'contextclick': 'context_click',
                    'mousedown': 'click_and_hold', 'mouseup': 'release',
                    'mousemove': 'move_to_element', 'mouseover': 'move_to_element',
                    'mouseout': 'move_to_element_with_offset'}

def save_screenshot(driver, root, name):
    import tempfile
    import uuid
    if not name:
        name = 'screenshot-' + uuid.uuid4().hex + '.png'
    if not root or not os.path.isdir(root) or os.path.islink(root):
        raise RuntimeError('Selenium screenshot requires a private artifact directory')
    try:
        if not re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9_.-]{0,119}\.[Pp][Nn][Gg]', name):
            raise ValueError()
        data = driver.get_screenshot_as_png()
        if not data.startswith(b'\x89PNG\r\n\x1a\n'):
            raise ValueError()
        # Keep names literal and each worker in its own mode-0700 directory.
        folder = getattr(driver, '_miniperf_screenshots', None)
        if folder is None:
            folder = driver._miniperf_screenshots = tempfile.mkdtemp(prefix='selenium-screenshots-', dir=root)
        if os.path.islink(folder) or os.path.realpath(folder) != os.path.join(os.path.realpath(root), os.path.basename(folder)):
            raise ValueError()
        def exclusive(path, flags):
            if os.open not in os.supports_dir_fd:
                return os.open(path, flags, 0o600)
            directory = os.open(folder, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                return os.open(name, flags, 0o600, dir_fd=directory)
            finally:
                os.close(directory)
        with open(os.path.join(folder, name), 'xb', opener=exclusive) as stream:
            stream.write(data)
    except Exception:
        raise RuntimeError('Cannot save Selenium screenshot') from None

def ready_for_action(driver, element, kind):
    if kind in ('type', 'keys', 'submit'):
        tag = element.tag_name
        field = element.get_attribute('type') if tag == 'input' else None
        if (kind == 'submit' and (tag == 'form' or field == 'hidden')) or (kind != 'submit' and field == 'file'):
            return element.is_enabled()
    if not element.is_displayed():
        return False
    if kind in ('mousemove', 'mouseover', 'mouseout'):
        return True
    if not element.is_enabled():
        return False
    return driver.execute_script("""
        const el = arguments[0];
        el.scrollIntoView({block:'center', inline:'center'});
        const rect = el.getBoundingClientRect();
        const hit = el.getRootNode().elementFromPoint(rect.left+rect.width/2, rect.top+rect.height/2);
        return Boolean(hit && (el.contains(hit) || (hit.tagName === 'LABEL' && hit.control === el)));
    """, element)

def wait_for_action(driver, element, locate, kind, seconds):
    # Only readiness is repeatable. Hand the element to Selenium once, even
    # when the readiness deadline expires and native behavior must decide.
    deadline = time.monotonic() + seconds
    while True:
        try:
            if ready_for_action(driver, element, kind):
                return element
        except StaleElementReferenceException:
            pass
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return element
        time.sleep(min(remaining, 0.1))
        element = locate(max(0, deadline - time.monotonic()))

def read_value(target, read, seconds, relocate=None, expected=None, message=None):
    # A mismatch never selects a different alternative. Rebind a replaced DOM
    # node only when its original selector is unambiguous.
    deadline = time.monotonic() + seconds
    while True:
        try:
            actual = read(target)
        except StaleElementReferenceException:
            remaining = deadline - time.monotonic()
            if not relocate or remaining <= 0:
                raise
            target = relocate(remaining)
            continue
        if expected is None or actual == expected:
            return actual
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise AssertionError(message)
        time.sleep(min(0.1, remaining))

def dom_attribute(element, attribute):
    actual = element.get_dom_attribute(attribute)
    if actual is None:
        raise ValueError('Selenium attribute was not found')
    if attribute.lower() in ('href', 'src', 'action'):
        return element.get_property(attribute.lower())
    return actual

def run_actions(driver, actions, variables, timeout, host_assert, start_values, initial_names, screenshot_root=None, auto_wait=0):
    for action in actions:
        kind = action['kind']
        if kind == 'testData':
            driver._miniperf_publisher.perform(action)
            continue
        if kind == 'hostAssertion':
            if host_assert is None:
                raise RuntimeError('runtime AI evaluation channel is not configured')
            host_assert(driver, action['value'])
            continue
        encode = js_value if kind in ('scriptEval','storeEval','assertEval') else html_value if kind == 'editContent' else str
        value = resolve_variables(action['value'], variables, encode) if 'value' in action else None
        if kind == 'screenshot':
            save_screenshot(driver, screenshot_root, action.get('name'))
        elif kind == 'pauseFor':
            time.sleep(action['seconds'])
        elif kind == 'reset':
            for name in action['names']:
                if name in start_values:
                    variables[name] = start_values[name]
                elif name not in initial_names:
                    variables.pop(name, None)
        elif kind == 'setCookie':
            driver.add_cookie({'name':action['cookie'], 'value':value, 'path':'/'})
        elif kind == 'storeCookie':
            cookie = driver.get_cookie(action['cookie'])
            if cookie is None:
                raise ValueError('Selenium cookie was not found')
            variables[action['variable']] = cookie['value']
        elif kind == 'storeStorage':
            area = {'local':'localStorage', 'session':'sessionStorage'}[action['area']]
            stored = driver.execute_script('return window[arguments[0]].getItem(arguments[1]);', area, action['key'])
            if stored is None:
                raise ValueError('Selenium storage key was not found')
            variables[action['variable']] = stored
        elif kind == 'storeUrl':
            url = driver.current_url
            if 'queryParam' in action:
                values = parse_qs(urlsplit(url).query, keep_blank_values=True).get(action['queryParam'])
                if values is None:
                    raise ValueError('Selenium query parameter was not found')
                url = values[0]
            variables[action['variable']] = url
        elif kind == 'scriptEval':
            driver.execute_script(value)
        elif kind in ('assertEval', 'storeEval'):
            result = driver.execute_script('return ' + value + ';')
            if kind == 'storeEval':
                variables[action['variable']] = result
            elif not result:
                raise AssertionError('Selenium expression assertion failed')
        elif kind in ('go','openWindow'):
            if not re.match(r'^https?://', value, re.I):
                raise ValueError('Invalid Selenium URL')
            if kind == 'openWindow':
                driver.execute_script('window.open(arguments[0]);', value)
                driver.switch_to.window(driver.window_handles[-1])
            else:
                driver.get(value)
        elif kind == 'storeTitle':
            variables[action['variable']] = driver.title
        elif kind == 'storeString':
            variables[action['variable']] = value
        elif kind == 'assertTitle':
            read_value(driver, lambda page: page.title, auto_wait, expected=value, message='Selenium title assertion failed')
        else:
            locators = [(entry['by'], resolve_variables(entry['selector'], variables))
                        for entry in action['locators']]
            shadow = len(locators) == 1 and locators[0][0] == 'shadow'
            def locate(seconds):
                if not shadow:
                    return find_element(driver, locators, seconds, kind)
                driver.implicitly_wait(seconds)
                try:
                    return find_shadow_element(driver, locators[0][1])
                finally:
                    driver.implicitly_wait(0)
            if kind == 'waitFor':
                if shadow:
                    driver.implicitly_wait(timeout)
                    try:
                        wait_for_shadow(driver, action['condition'], locators[0][1], action['timeout'])
                    finally:
                        driver.implicitly_wait(0)
                else:
                    wait_for(driver, action['condition'], locators, action['timeout'])
                continue
            element = locate(timeout)
            if auto_wait and kind in (*POINTER_COMMANDS, 'click', 'type', 'keys', 'submit', 'select', 'editContent'):
                element = wait_for_action(driver, element, locate, kind, auto_wait)
            if kind == 'click':
                if shadow:
                    driver.execute_script('arguments[0].click()', element)
                else:
                    element.click()
            elif kind == 'editContent':
                driver.execute_script('arguments[0].innerHTML = arguments[1];', element, value)
            elif kind == 'submit':
                element.submit()
            elif kind in POINTER_COMMANDS:
                chain = getattr(ActionChains(driver), POINTER_COMMANDS[kind])
                offsets = (-10, -10) if kind == 'mouseout' else ()
                chain(element, *offsets).perform()
            elif kind in ('type', 'keys'):
                if kind == 'type':
                    element.clear()
                key = getattr(Keys, value[4:]) if action['value'].startswith('KEY_') else value
                element.send_keys(key)
            elif kind == 'select':
                Select(element).select_by_visible_text(value)
            else:
                retry = locate if len(locators) == 1 else None
                if kind == 'storeAttribute':
                    read = lambda node: dom_attribute(node, action['attribute'])
                else:
                    attribute = 'innerText' if kind in ('storeText', 'assertText') else 'value'
                    read = lambda node: node.get_attribute(attribute)
                if kind in ('storeText', 'storeValue', 'storeAttribute'):
                    variables[action['variable']] = read_value(element, read, auto_wait, retry)
                else:
                    read_value(element, lambda node: read(node).strip(), auto_wait, retry,
                               value.strip(), 'Selenium element assertion failed')

class FlowMarkers:
    def __init__(self, driver, scenario):
        self.driver = driver
        self.suite = scenario
        self.handlers = []
        self.iteration = None
        try:
            import apiritif
        except ModuleNotFoundError as error:
            if error.name != 'apiritif':
                raise
            return
        state = apiritif.get_from_thread_store(['scenario_name', 'test_suite', 'data_sources', 'action_handlers'])
        if state:
            name, suite, data, handlers = state
            self.suite = name or suite or scenario
            self.handlers = handlers or []
            if data:
                self.iteration = apiritif.get_iteration()

    def start_fields(self, label):
        fields = {'testCaseName': label, 'testSuiteName': self.suite}
        if self.iteration is not None:
            fields['testDataIterationId'] = self.iteration
        return fields

    def send(self, stage, fields):
        for handler in self.handlers:
            handler.handle(self.driver.session_id, 'test_case_' + stage, fields)
        for attempt in range(3):
            try:
                self.driver.execute_script('/* FLOW_MARKER test-case-' + stage + ' */', fields)
                break
            except Exception:
                if attempt < 2:
                    time.sleep(1)
                else:
                    import logging
                    logging.getLogger(__name__).warning('Selenium flow marker delivery failed')

    def skipped(self, labels):
        for label in labels:
            for handler in self.handlers:
                try:
                    handler.handle(self.driver.session_id, 'test_case_start', self.start_fields(label))
                    handler.handle(self.driver.session_id, 'test_case_stop', {'status':'skipped', 'message':''})
                except Exception:
                    import logging
                    logging.getLogger(__name__).warning('Selenium skipped-step handler failed')

def run_journey(driver, config, host_assert, capture):
    variables = {name:resolve_variables(value,{}) if name in config.get('templateVariables',[]) else value for name,value in config['variables'].items()}
    start_values = {name:variables[name] for name in config.get('startNames',[]) if name in variables}
    initial_names = set(variables)
    private = has_runtime_values(config)
    mask_values = [value for key,value in os.environ.items() if key.startswith('MAXOPERF_RUNTIME__') and value] if private else []
    first_error = None
    markers = FlowMarkers(driver, config['scenarioName']) if config.get('markers') else None
    if markers and config.get('feederIteration') is not None:
        markers.iteration = config['feederIteration']
    with open(config['transactionPath'], 'w', encoding='utf-8') as report:
        for index, transaction in enumerate(config['transactions']):
            label = resolve_variables(transaction['label'], variables,
                                      (lambda _: '[REDACTED]') if config.get('privateValues') else str)
            for secret in sorted(mask_values,key=len,reverse=True):
                label = label.replace(secret,'[REDACTED]')
            started = time.time_ns() / 1e6
            clock = time.perf_counter_ns()
            error = None
            try:
                if markers:
                    markers.send('start', markers.start_fields(label))
                run_actions(driver, transaction['actions'], variables, config['timeout'], host_assert, start_values, initial_names, config.get('screenshotRoot'), config.get('autoWait', 0))
            except Exception as failure:
                if private and not (isinstance(failure,KeyError) and str(failure.args[0]).startswith('MAXOPERF_RUNTIME__')):
                    failure = AssertionError('Selenium assertion failed') if isinstance(failure,AssertionError) else RuntimeError('Selenium action failed')
                error = failure
                if first_error is None:
                    first_error = failure
            elapsed = (time.perf_counter_ns() - clock) / 1e6
            ended = time.time_ns() / 1e6
            result = {'index': index, 'label': label, 'start': started, 'end': ended, 'elapsed': elapsed,
                      'error': type(error).__name__ if error is not None else None,
                      'assertion': isinstance(error, AssertionError)}
            report.write(json.dumps(result) + '\n')
            report.flush()
            if markers:
                status = 'passed' if error is None else 'failed' if isinstance(error, AssertionError) else 'broken'
                markers.send('stop', {'status': status, 'message': '' if error is None else str(error)})
            if capture:
                capture.drain(driver)
            if error is not None and (config['stopAfterFailure'] or host_assert is not None):
                if markers and config['stopAfterFailure']:
                    markers.skipped(item['label'] for item in config['transactions'][index + 1:])
                break
    if first_error is not None:
        raise first_error

def has_runtime_values(config):
    return config.get('privateValues', False) or 'MAXOPERF_RUNTIME__' in json.dumps([config['variables'],config['transactions']])

class FailedResponses:
    def __init__(self, private=False):
        self.private = private
        self.requests = {}
        self.failed = {}
        self.captures = []

    def drain(self, driver, final=False):
        for entry in driver.get_log('performance'):
            event = json.loads(entry['message'])['message']
            method, params = event['method'], event.get('params', {})
            key = params.get('requestId')
            if method == 'Network.requestWillBeSent':
                self.requests[key] = params
            elif method == 'Network.responseReceived' and params['response']['status'] >= 400:
                self.failed[key] = params
            elif method in ('Network.loadingFinished', 'Network.loadingFailed'):
                self.collect(driver, key)
        if final:
            for key in list(self.failed):
                self.collect(driver, key)

    def collect(self, driver, key):
        request = self.requests.pop(key, None)
        response = self.failed.pop(key, None)
        if not request or not response:
            return
        if self.private:
            self.captures.append({'request':{'wallTime':request['wallTime'],'timestamp':request['timestamp'],'request':{'url':'[REDACTED]','method':request['request']['method']}},
                                  'response':{'timestamp':response['timestamp'],'response':{'status':response['response']['status']}},
                                  'body64':None,'bodyError':'Exchange details withheld for runtime-private Selenium data'})
            return
        try:
            body = driver.execute_cdp_cmd('Network.getResponseBody', {'requestId': key})
            data = base64.b64decode(body['body']) if body.get('base64Encoded') else body['body'].encode('utf-8')
            if len(data) > 2097152:
                raise ValueError('Selenium response evidence exceeds processing budget')
            body64, body_error = base64.b64encode(data).decode('ascii'), None
        except Exception:
            body64, body_error = None, 'response body unavailable or exceeds evidence budget'
        self.captures.append({'request': request, 'response': response, 'body64': body64, 'bodyError': body_error})

`;


export function seleniumScript(payload: string): string {
  return `import base64, importlib, json, os
from selenium import webdriver
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By
${seleniumRuntime}
${publisherBridge}
${seleniumJob}
CONFIG = json.loads(${payload})

def test_browser():
    config = CONFIG
    publisher = TestDataBridge(config['publisherCommand'], os.environ.pop('MINIPERF_SELENIUM_PUBLISH_ENDPOINT', ''), config.get('feederIteration')) if config.get('publisherCommand') else None
    host_assert = importlib.import_module(config['hostModule']).create_assert_only_host() if config['hostModule'] else None
    options = webdriver.ChromeOptions()
    proxy = os.environ.pop('MINIPERF_SELENIUM_RECORDER', None)
    if proxy:
        if os.name == 'nt':
            own_browser_tree()
        options.add_argument('--proxy-server=' + proxy)
    if config['chromeBinary']:
        options.binary_location = config['chromeBinary']
    if config['headless']:
        options.add_argument('--headless=new')
        options.add_argument('--disable-dev-shm-usage')
        options.add_argument('--disable-gpu')
    if config['noSandbox']:
        options.add_argument('--no-sandbox')
    capture = FailedResponses(has_runtime_values(config)) if config['capture'] else None
    if capture:
        options.set_capability('goog:loggingPrefs', {'performance':'ALL'})
    driver = webdriver.Chrome(options=options, service=Service(config['driverPath']) if config['driverPath'] else Service())
    try:
        if publisher:
            driver._miniperf_publisher = publisher
        if capture:
            driver.execute_cdp_cmd('Network.enable', {})
        run_journey(driver, config, host_assert, capture)
    finally:
        try:
            if capture:
                capture.drain(driver, final=True)
                with open(config['evidencePath'], 'w', encoding='utf-8') as stream:
                    json.dump(capture.captures, stream)
        finally:
            try:
                if publisher:
                    publisher.close()
            finally:
                driver.quit()
`;
}
