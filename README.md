# CEO Club Hub

Central de aplicativos do CEO Club para clínicas odontológicas. A landing usa HTML, CSS e JavaScript. A abertura segue a direção visual da plataforma de membros da Mentoria, com tipografia serifada, fundo azul-marinho e a arte 3D do infinito em `dist/assets/hero.webp`. O símbolo oficial em `dist/assets/logo-ceo-club.png` é mantido no repositório site-ceo-hub em `public/images/logo-ceo-club.png`.

## Acessos atuais

O botão **Área de acesso** leva a `/acesso/`. A equipe entra com o usuário `@ceoclubhub`. Na mesma página estão a ativação, a recuperação por código emitido pelo suporte e o formulário de chamado público.

Em `/espaco/`, o Hub carrega as permissões do servidor e exibe na lateral as logos dos aplicativos liberados. A opção de tela cheia atende navegadores que limitam cookies em conteúdo incorporado. As funções de cada setor e seus dados continuam nos aplicativos de origem.

| Aplicativo | Área | Chave de integração |
| --- | --- | --- |
| AVERA | CRC e comercial | `avera` |
| NEZVA | Administrativo e clínico | `nezva` |
| LYVRA | Financeiro | `lyvra` |
| STERYA | Esterilização e protético | `sterya` |
| RE-HUMAN | Recursos humanos | `re-human` |
| CEO Club Mentoria | Aulas, atividades e encontros | `mentoria` |
| Métricas | Minhas ações por período, sistema e unidade. Visão da equipe conforme a função | Interno do Hub |
| Central de Suporte | Chamados, acessos e integrações | `central` |

A [configuração do login e dos conectores](docs/hub-access.md) inclui o vínculo ao perfil local, a inicialização do suporte e os testes em PostgreSQL.

## Diagnóstico da clínica

O botão Descubra sua dor abre 10 perguntas sobre cinco áreas. As duas respostas aplicáveis de cada área têm o mesmo peso. As frequências recebem valores de 0 a 4. O percentual é a pontuação dividida pelo máximo possível nas respostas aplicáveis. A opção Não se aplica é excluída do cálculo. O resultado recomenda o aplicativo associado a cada área empatada no maior percentual positivo. As respostas ficam em memória até a página ser recarregada.

## Método CEO

A aba Sobre apresenta o Método CEO da Dra. Luciana Rocha, relaciona o método à rotina que ela aplica na clínica e leva ao site da Mentoria CEO Club. O retrato fornecido da Dra. Luciana está em `dist/assets/dra-luciana-rocha.png`. O enquadramento é definido no CSS.

## Planos e suporte

A página mostra os valores de tabela por unidade da proposta Plano de Licenciamento CEO Club Hub. Cada anual equivale a dez mensalidades em pagamento único e está previsto para após a validação do piloto. A primeira cobrança de tabela soma a assinatura ao valor único de implantação. A equipe informa a condição para mentorados em atendimento individual e valida o código da mentoria. Ajustes de regras da clínica, personalizações, migrações, unidades adicionais, Clinicorp e serviços por uso são tratados à parte.

O botão de teste abre o WhatsApp com o pedido de 7 dias para a equipe combinar o início do acesso. Os botões de demonstração e de consulta da condição para mentorados usam o mesmo contato institucional.

O atalho Suporte abre `/suporte/`. A Central compartilha com a Mentoria o banco de chamados, os comprovantes e o histórico. O gerenciamento de identidades do Hub exige um chamado correspondente, encaminhado pelo suporte, aprovado pela Dra. Luciana e em execução. A senha é criada pelo usuário na área de acesso.

A abertura geral de chamados registra o **CEO Club Hub** automaticamente. Os atalhos específicos exibem o aplicativo de origem no campo **Sistema**. Pedidos de acesso sempre usam o CEO Club Hub.

## Verificação

Execute `npm ci && npm test` para os testes do serviço de autenticação. A parte pública está em `dist/` e o endpoint Vercel em `api/hub.js`. Teste os endereços autorizados de retorno em HTTPS e com os segredos próprios do ambiente. O atendimento público, a integração de cada sistema e os perfis de usuários precisam estar configurados na implantação que será utilizada pela equipe.
