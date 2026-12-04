# CEO Club Hub

Central de aplicativos do CEO Club para clínicas odontológicas. A landing usa HTML, CSS e JavaScript. A abertura segue a direção visual da plataforma de membros da Mentoria, com tipografia serifada, fundo azul-marinho e a arte 3D do infinito em `dist/assets/hero.webp`. O símbolo oficial em `dist/assets/logo-ceo-club.png` é mantido no repositório site-ceo-hub em `public/images/logo-ceo-club.png`.

## Acessos atuais

Os cartões, nomes anteriores, áreas, estados e destinos ficam em `dist/index.html`. A busca e os filtros atuam nos próprios cartões. Cada sistema verifica as permissões do seu próprio acesso. CRM e ADM já compartilham a sessão do AVERA, com autorização adicional para acessar o ADM na unidade.

| Aplicativo | Nome conhecido | Destino atual | Rota planejada |
| --- | --- | --- | --- |
| CEO Club CRM | AVERA | https://averacrc.com.br/ | `/apps/crm` |
| CEO Club ADM | NEZVA | https://averacrc.com.br/nezva | `/apps/adm` |
| CEO Club Finance | LYVRA | https://lyvrafinanceiro.com.br/ | `/apps/finance` |
| CEO Club CPE | STERYA | https://sterya.vercel.app/login | `/apps/cpe` |
| Recursos Humanos | RE-HUMAN | Em desenvolvimento | `/apps/rh` |
| CEO Club Mentoria | Plataforma de aulas | https://www.ceoclubmentoria.app.br/ | `/apps/mentoria` |

O domínio ceoclubmentoria.com.br abre o site institucional. O cartão da Mentoria aponta para a plataforma de aulas.

## Diagnóstico da clínica

O botão Descubra sua dor abre 10 perguntas sobre cinco áreas. As duas respostas aplicáveis de cada área têm o mesmo peso. As frequências recebem valores de 0 a 4. O percentual é a pontuação dividida pelo máximo possível nas respostas aplicáveis. A opção Não se aplica é excluída do cálculo. O resultado recomenda o aplicativo associado a cada área empatada no maior percentual positivo. As respostas ficam em memória até a página ser recarregada.

## Método CEO

A aba Sobre apresenta o Método CEO da Dra. Luciana Rocha, relaciona o método à rotina que ela aplica na clínica e leva ao site da Mentoria CEO Club. O retrato fornecido da Dra. Luciana está em `dist/assets/dra-luciana-rocha.png`. O enquadramento é definido no CSS.

## Planos e suporte

A página mostra os valores de tabela por unidade da proposta Plano de Licenciamento CEO Club Hub. Cada anual equivale a dez mensalidades em pagamento único e está previsto para após a validação do piloto. A primeira cobrança de tabela soma a assinatura ao valor único de implantação. A equipe informa a condição para mentorados em atendimento individual e valida o código da mentoria. Ajustes de regras da clínica, personalizações, migrações, unidades adicionais, Clinicorp e serviços por uso são tratados à parte.

O botão de teste abre o WhatsApp com o pedido de 7 dias para a equipe combinar o início do acesso. Os botões de demonstração e de consulta da condição para mentorados usam o mesmo contato institucional.

O atalho Suporte aponta para o aviso no rodapé até a Central de Suporte entrar em produção. Após validar o formulário sem cadastro, use [Abrir chamado](https://www.ceoclubmentoria.app.br/central-suporte?novo=1) como destino. A Central recebe pedidos de acesso, senha, código, mudanças e ajuda com os sistemas.

## Verificação

Para abrir localmente, execute `python -m http.server 8000 --directory dist`. O arquivo `vercel.json` define `dist` como diretório publicado pela Vercel. Confira a navegação em desktop e celular. Verifique se os títulos das seções ficam visíveis ao seguir seus atalhos. Confira também os destinos dos cartões, a busca, os filtros, o diagnóstico, a mudança de periodicidade, a FAQ e o suporte. No diagnóstico, valide voltar, retomar, não aplicável, empate e abrir o aplicativo indicado no catálogo. Para verificar a sintaxe do JavaScript, execute `node --check dist/assets/catalogo.js`.
