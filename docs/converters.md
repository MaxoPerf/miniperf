# Configuration converters

`jmx2yaml`, `soapui2yaml`, and `swagger2yaml` read a local source and write a miniperf configuration. With no input they print usage. Use `-o` to choose an output path, `-j` for JSON (YAML is the default), `-q` to suppress the success message, and `-l` to append the success message to a log. The default output is the input filename followed by `.yaml` or `.json`. Conversion errors return 1; invalid command options return 2. A conversion does not execute the generated configuration.

These converters currently support a limited subset and fail for several unsupported constructs:

- `jmx2yaml` handles thread groups containing direct HTTP samplers with simple URL, method and redirect properties. `-d` writes a copy of the input JMX, replacing an existing dump. Controllers, sampler children, assertions, request bodies and other sampler properties are not supported.
- `soapui2yaml` handles REST interfaces and test cases with basic HTTP, REST and SOAP requests, properties and contains assertions. `-t` selects a test case by name. Transfer and script steps, complex authentication and some interface details require manual migration.
- `swagger2yaml` handles basic Swagger 2.0 paths, operations and required path, query and header parameters. `--parameter-interpolation` accepts `values`, `variables` or `none`; `--scenarios-from-paths` creates a scenario for each path. Local or remote references and path-level parameters are not supported. OpenAPI 3 is not supported. Body schemas are not expanded into sample payloads; variables mode uses a body placeholder.

Review generated requests before running them. Credentials, complex security schemes, assertions, scripting, schema generation, custom controllers and extraction rules require manual migration. XML inputs with DTD or entity declarations are rejected.
